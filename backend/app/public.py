from datetime import timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from sqlalchemy import or_, select

from .agents import AgentRun, awaiting_ticket_details
from .db import set_tenant, transaction
from .models import Business, Conversation, Message, Ticket, now
from .rag import load_upload
from .schemas import Chat, Guest
from .security import bearer, business_by_code, claims, limit, require_support_channel, sign, ticket_reference
from .storage import store_blob
from .support import customer_ticket, message_view, notify
from .workspace import assistant_for, download, timeline

router = APIRouter(prefix="/public", tags=["Customer support"])


def public_directory_card(business: Business) -> dict:
    return {
        "id": business.id,
        "code": business.code,
        "name": business.name,
        "category": business.category,
        "description": business.description,
        "logo_url": business.logo_url,
        "accent": business.accent,
        "email": business.email,
        "phone": business.phone,
        "website_url": business.website_url,
        "support_hours": business.support_hours,
        "verified": business.verified,
        "channels": business.channels or {"chat": True, "tickets": True, "calls": True, "ai": True},
    }


@router.get("/businesses")
def list_public_businesses(
    q: str = Query("", max_length=120),
    category: str = Query("", max_length=64),
    offset: int = Query(0, ge=0),
):
    with transaction() as db:
        statement = select(Business).where(Business.visibility == "public")
        if category:
            statement = statement.where(Business.category == category)
        if q.strip():
            term = q.strip()
            statement = statement.where(
                or_(
                    Business.name.icontains(term, autoescape=True),
                    Business.description.icontains(term, autoescape=True),
                    Business.category.icontains(term, autoescape=True),
                    Business.code.icontains(term, autoescape=True),
                )
            )
        rows = db.scalars(statement.order_by(Business.verified.desc(), Business.name).offset(offset).limit(60))
        return [public_directory_card(row) for row in rows]


@router.get("/{code}")
def public_business(code: str):
    with transaction() as db:
        business = business_by_code(db, code)
        set_tenant(db, business.id)
        assistant = assistant_for(db, business.id)
        return {
            **public_directory_card(business),
            "assistant": assistant.name,
            "welcome": assistant.welcome,
            "suggestions": assistant.suggestions,
        }


@router.post("/{code}/conversations", status_code=201)
def start_conversation(code: str, data: Guest, request: Request):
    limit(request, "guest-create", 12)
    with transaction() as db:
        tenant = business_by_code(db, code).id
    with transaction(tenant) as db:
        row = Conversation(tenant_id=tenant, customer_name=data.name, customer_email=str(data.email or ""))
        db.add(row)
        db.flush()
        return {"token": sign("guest", row.id, timedelta(days=30), tenant=tenant, code=code), "id": row.id}


def guest_claims(code: str, auth=Depends(bearer)):
    token = claims(auth, "guest")
    if token.get("code") != code.strip().lower():
        raise HTTPException(404, "Conversation not found")
    return token


def guest_conversation(db, token, lock=False):
    statement = select(Conversation).where(Conversation.id == token["sub"], Conversation.tenant_id == token["tenant"],
                                            Conversation.mode != "preview")
    row = db.scalar(statement.with_for_update() if lock else statement)
    if not row:
        raise HTTPException(404, "Conversation not found")
    return row


@router.get("/{code}/conversation")
def history(offset: int = Query(0, ge=0), token=Depends(guest_claims)):
    tenant = token["tenant"]
    with transaction(tenant) as db:
        row = guest_conversation(db, token)
        rows = db.scalars(select(Ticket).where(Ticket.tenant_id == tenant, Ticket.conversation_id == row.id)
                          .order_by(Ticket.updated_at.desc()).limit(50))
        return {
            "mode": row.mode,
            "messages": timeline(db, tenant, row.id, offset),
            "tickets": [
                {"id": t.id, "reference": ticket_reference(t.id), "title": t.title, "status": t.status}
                for t in rows
            ],
        }


@router.get("/{code}/tickets/{ticket_id}")
def ticket_status(ticket_id: str, token=Depends(guest_claims)):
    with transaction(token["tenant"]) as db:
        row = customer_ticket(db, token["tenant"], token["sub"], ticket_id)
        if not row:
            raise HTTPException(404, "Ticket not found in this conversation")
        return {"id": row.id, "reference": ticket_reference(row.id), "title": row.title, "status": row.status}


@router.post("/{code}/conversation/outcome", status_code=204)
def outcome(token=Depends(guest_claims)):
    with transaction(token["tenant"]) as db:
        row = guest_conversation(db, token, lock=True)
        if row.mode != "ai" or row.outcome != "answered":
            raise HTTPException(409, "There is no AI answer to confirm")
        row.outcome = "grounded"


@router.post("/{code}/conversation/messages")
def chat(data: Chat, request: Request, token=Depends(guest_claims)):
    limit(request, "chat-ip", 25)
    limit(request, "chat", 8, subject=token["sub"])
    tenant = token["tenant"]
    with transaction(tenant) as db:
        if data.action == "create_ticket":
            require_support_channel(db.get(Business, tenant), "tickets")
        row = guest_conversation(db, token, lock=True)
        context = timeline(db, tenant, row.id)[-10:]
        history = [{"role": item["role"], "body": item["body"][:1600]} for item in context]
        db.add(Message(tenant_id=tenant, conversation_id=row.id, role="customer", body=data.body))
        row.unread, row.updated_at = True, now()
        notify(db, tenant, "new_message", "New customer message", row.id)
        if row.mode == "human" and data.action not in ("update_ticket", "create_ticket") and not awaiting_ticket_details(history):
            return {"body": None, "sources": [], "status": "human"}
        assistant = assistant_for(db, tenant)
        result = AgentRun(db, row, data, history, assistant).run()
        db.add(Message(tenant_id=tenant, conversation_id=row.id, role="assistant", body=result["body"],
                       sources=result.get("sources", [])))
        if result["status"] == "grounded" and row.outcome in ("open", "answered"):
            row.outcome = "answered"
        return result


@router.post("/{code}/conversation/attachments", status_code=201)
def attach(request: Request, file: UploadFile = File(...), token=Depends(guest_claims)):
    limit(request, "guest-attachments", 10, subject=token["sub"])
    with transaction(token["tenant"]) as db:
        row = guest_conversation(db, token, lock=True)
        name, kind, data = load_upload(file, attachment=True)
        stored = store_blob(row.tenant_id, "attachments", kind, data)
        message = Message(
            tenant_id=row.tenant_id,
            conversation_id=row.id,
            role="customer",
            body=name,
            attachment_name=name,
            attachment=stored["data"],
            storage_provider=stored["storage_provider"],
            storage_key=stored["storage_key"],
            mime_type=stored["mime_type"],
            file_size=stored["file_size"],
            checksum=stored["checksum"],
        )
        row.unread, row.updated_at = True, now()
        notify(db, row.tenant_id, "new_message", "Customer sent an attachment", row.id)
        db.add(message)
        db.flush()
        return message_view(message)


@router.get("/{code}/conversation/attachments/{message_id}")
def attachment(message_id: str, token=Depends(guest_claims)):
    with transaction(token["tenant"]) as db:
        return download(db, token["tenant"], token["sub"], message_id)
