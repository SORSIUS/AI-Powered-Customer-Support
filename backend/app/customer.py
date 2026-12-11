from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from .agents import AgentRun, awaiting_ticket_details
from .db import transaction
from .models import Activity, Business, CallRequest, Conversation, CustomerDevice, CustomerPreference, Message, Notification, Ticket, User, now
from .public import public_directory_card
from .rag import load_upload
from .schemas import CallCreate, Chat, CustomerFeedback, CustomerPreferenceInput, CustomerTicketCreate, DeviceInput, Profile, Status
from .security import business_by_code, limit, public_user, require_support_channel, staff_id, ticket_reference
from .storage import store_blob
from .support import ACTIVE, CONFIRMATION_TARGETS, activity, call_view, create_ticket, message_view, notify, resolve_escalation, ticket_view
from .workspace import assistant_for, download, timeline

router = APIRouter(prefix="/customer", tags=["Customer portal"])


def _owned_conversation(customer_id: str, conversation_id: str) -> tuple[str, str]:
    with transaction(customer=customer_id) as db:
        row = db.scalar(
            select(Conversation).where(
                Conversation.id == conversation_id,
                Conversation.customer_user_id == customer_id,
                Conversation.mode != "preview",
            )
        )
        if not row:
            raise HTTPException(404, "Conversation not found")
        return row.tenant_id, row.id


def _owned_ticket(customer_id: str, ticket_id: str) -> tuple[str, str]:
    with transaction(customer=customer_id) as db:
        row = db.scalar(select(Ticket).where(Ticket.id == ticket_id, Ticket.customer_user_id == customer_id))
        if not row:
            raise HTTPException(404, "Ticket not found")
        return row.tenant_id, row.id


@router.get("/overview")
def overview(customer_id: str = Depends(staff_id)):
    with transaction(customer=customer_id) as db:
        tickets = list(
            db.scalars(
                select(Ticket)
                .where(Ticket.customer_user_id == customer_id)
                .order_by(Ticket.updated_at.desc())
                .limit(50)
            )
        )
        conversations = list(
            db.scalars(
                select(Conversation)
                .where(Conversation.customer_user_id == customer_id, Conversation.mode != "preview")
                .order_by(Conversation.updated_at.desc())
                .limit(20)
            )
        )
        calls = list(
            db.scalars(
                select(CallRequest)
                .where(CallRequest.customer_user_id == customer_id)
                .order_by(CallRequest.updated_at.desc())
                .limit(20)
            )
        )
        unread_notifications = db.scalar(
            select(func.count()).where(
                Notification.user_id == customer_id,
                Notification.audience == "customer",
                Notification.read.is_(False),
            )
        ) or 0
        tenant_ids = {t.tenant_id for t in tickets} | {c.tenant_id for c in conversations} | {c.tenant_id for c in calls}
        businesses = (
            {b.id: b for b in db.scalars(select(Business).where(Business.id.in_(tenant_ids)))}
            if tenant_ids
            else {}
        )

        def b_meta(tenant_id: str) -> dict:
            b = businesses.get(tenant_id)
            return {"business_name": b.name, "business_code": b.code, "business_accent": b.accent} if b else {}

        open_count = sum(1 for t in tickets if t.status in ACTIVE)
        resolved_count = sum(1 for t in tickets if t.status in (Status.resolved, Status.closed))
        awaiting_count = sum(1 for t in tickets if t.status == Status.waiting or t.status in CONFIRMATION_TARGETS)
        active_calls = [c for c in calls if c.status in ("requested", "accepted", "scheduled", "in_progress")]

        return {
            "stats": {
                "total_tickets": len(tickets),
                "open_tickets": open_count,
                "awaiting_response": awaiting_count,
                "resolved_tickets": resolved_count,
                "conversations": len(conversations),
                "active_calls": len(active_calls),
                "unread_notifications": unread_notifications,
            },
            "recent_tickets": [{**ticket_view(t), **b_meta(t.tenant_id)} for t in tickets[:6]],
            "recent_conversations": [
                {
                    "id": c.id,
                    "tenant_id": c.tenant_id,
                    "mode": c.mode,
                    "outcome": c.outcome,
                    "subject": c.subject,
                    "updated_at": c.updated_at,
                    **b_meta(c.tenant_id),
                }
                for c in conversations[:6]
            ],
            "upcoming_calls": [{**call_view(c), **b_meta(c.tenant_id)} for c in active_calls[:5]],
            "contacted_businesses": [public_directory_card(b) for b in businesses.values() if b.visibility in ("public", "private")],
        }


@router.get("/profile")
def get_profile(customer_id: str = Depends(staff_id)):
    with transaction() as db:
        user = db.get(User, customer_id)
        return public_user(user)


@router.patch("/profile")
def update_profile(data: Profile, customer_id: str = Depends(staff_id)):
    with transaction() as db:
        user = db.get(User, customer_id)
        user.name = data.name
        if "phone" in data.model_fields_set:
            user.phone = data.phone.strip()
        if "avatar_url" in data.model_fields_set:
            user.avatar_url = str(data.avatar_url) if data.avatar_url else ""
        if "bio" in data.model_fields_set:
            user.bio = data.bio.strip()
        if data.default_mode:
            user.default_mode = data.default_mode
        return public_user(user)


@router.get("/preferences")
def get_preferences(customer_id: str = Depends(staff_id)):
    with transaction() as db:
        pref = db.scalar(select(CustomerPreference).where(CustomerPreference.user_id == customer_id))
        return {
            "email_notifications": pref.email_notifications if pref else True,
            "push_notifications": pref.push_notifications if pref else True,
            "preferred_contact_method": pref.preferred_contact_method if pref else "chat",
        }


@router.put("/preferences")
def update_preferences(data: CustomerPreferenceInput, customer_id: str = Depends(staff_id)):
    with transaction() as db:
        pref = db.scalar(select(CustomerPreference).where(CustomerPreference.user_id == customer_id).with_for_update())
        if pref:
            pref.email_notifications = data.email_notifications
            pref.push_notifications = data.push_notifications
            pref.preferred_contact_method = data.preferred_contact_method
        else:
            db.add(CustomerPreference(user_id=customer_id, **data.model_dump()))
        return data


@router.get("/conversations")
def list_conversations(customer_id: str = Depends(staff_id)):
    with transaction(customer=customer_id) as db:
        rows = list(
            db.scalars(
                select(Conversation)
                .where(Conversation.customer_user_id == customer_id, Conversation.mode != "preview")
                .order_by(Conversation.updated_at.desc())
                .limit(60)
            )
        )
        tenant_ids = {row.tenant_id for row in rows}
        businesses = (
            {b.id: b for b in db.scalars(select(Business).where(Business.id.in_(tenant_ids)))}
            if tenant_ids
            else {}
        )
        return [
            {
                "id": row.id,
                "tenant_id": row.tenant_id,
                "business_name": businesses[row.tenant_id].name if row.tenant_id in businesses else "Business",
                "business_code": businesses[row.tenant_id].code if row.tenant_id in businesses else "",
                "business_accent": businesses[row.tenant_id].accent if row.tenant_id in businesses else "#087b72",
                "channel": row.channel,
                "subject": row.subject,
                "mode": row.mode,
                "outcome": row.outcome,
                "updated_at": row.updated_at,
                "created_at": row.created_at,
            }
            for row in rows
        ]


@router.post("/businesses/{code}/conversations", status_code=201)
def start_or_resume_conversation(code: str, request: Request, customer_id: str = Depends(staff_id)):
    limit(request, "customer-conv-create", 20, subject=customer_id)
    with transaction() as db:
        business = business_by_code(db, code)
        user = db.get(User, customer_id)
        tenant_id, user_name, user_email = business.id, user.name, user.email
    with transaction(tenant_id, customer=customer_id) as db:
        existing = db.scalar(
            select(Conversation)
            .where(
                Conversation.tenant_id == tenant_id,
                Conversation.customer_user_id == customer_id,
                Conversation.mode != "preview",
            )
            .order_by(Conversation.updated_at.desc())
            .limit(1)
        )
        if existing:
            return {"id": existing.id, "tenant_id": tenant_id, "mode": existing.mode, "resumed": True}
        row = Conversation(
            tenant_id=tenant_id,
            customer_user_id=customer_id,
            customer_name=user_name,
            customer_email=user_email,
            channel="chat",
        )
        db.add(row)
        db.flush()
        return {"id": row.id, "tenant_id": tenant_id, "mode": row.mode, "resumed": False}


@router.get("/conversations/{conversation_id}")
def get_conversation(conversation_id: str, offset: int = Query(0, ge=0), customer_id: str = Depends(staff_id)):
    tenant_id, conv_id = _owned_conversation(customer_id, conversation_id)
    with transaction(tenant_id, customer=customer_id) as db:
        row = db.scalar(select(Conversation).where(Conversation.id == conv_id, Conversation.customer_user_id == customer_id))
        business = db.get(Business, tenant_id)
        tickets = db.scalars(
            select(Ticket)
            .where(Ticket.tenant_id == tenant_id, Ticket.conversation_id == conv_id, Ticket.customer_user_id == customer_id)
            .order_by(Ticket.updated_at.desc())
            .limit(50)
        )
        return {
            "id": row.id,
            "tenant_id": tenant_id,
            "business": public_directory_card(business) if business else None,
            "mode": row.mode,
            "outcome": row.outcome,
            "messages": timeline(db, tenant_id, conv_id, offset),
            "tickets": [
                {"id": t.id, "reference": ticket_reference(t.id), "title": t.title, "status": t.status}
                for t in tickets
            ],
        }


@router.post("/conversations/{conversation_id}/outcome", status_code=204)
def confirm_outcome(conversation_id: str, customer_id: str = Depends(staff_id)):
    tenant_id, conv_id = _owned_conversation(customer_id, conversation_id)
    with transaction(tenant_id, customer=customer_id) as db:
        row = db.scalar(
            select(Conversation)
            .where(Conversation.id == conv_id, Conversation.customer_user_id == customer_id)
            .with_for_update()
        )
        if row.mode != "ai" or row.outcome != "answered":
            raise HTTPException(409, "There is no AI answer to confirm")
        row.outcome = "grounded"


@router.post("/conversations/{conversation_id}/messages")
def send_conversation_message(conversation_id: str, data: Chat, request: Request, customer_id: str = Depends(staff_id)):
    limit(request, "customer-chat", 20, subject=customer_id)
    tenant_id, conv_id = _owned_conversation(customer_id, conversation_id)
    with transaction(tenant_id, customer=customer_id) as db:
        if data.action == "create_ticket":
            require_support_channel(db.get(Business, tenant_id), "tickets")
        row = db.scalar(
            select(Conversation)
            .where(Conversation.id == conv_id, Conversation.customer_user_id == customer_id)
            .with_for_update()
        )
        context = timeline(db, tenant_id, conv_id)[-10:]
        history = [{"role": item["role"], "body": item["body"][:1600]} for item in context]
        db.add(Message(tenant_id=tenant_id, conversation_id=conv_id, sender_user_id=customer_id, role="customer", body=data.body))
        row.unread, row.updated_at = True, now()
        notify(db, tenant_id, "new_message", f"New message from {row.customer_name}", conv_id)
        if row.mode == "human" and data.action not in ("update_ticket", "create_ticket") and not awaiting_ticket_details(history):
            return {"body": None, "sources": [], "status": "human"}
        assistant = assistant_for(db, tenant_id)
        result = AgentRun(db, row, data, history, assistant).run()
        db.add(
            Message(
                tenant_id=tenant_id,
                conversation_id=conv_id,
                role="assistant",
                body=result["body"],
                sources=result.get("sources", []),
            )
        )
        if result["status"] == "grounded" and row.outcome in ("open", "answered"):
            row.outcome = "answered"
        return result


@router.post("/conversations/{conversation_id}/attachments", status_code=201)
def attach_conversation_file(
    conversation_id: str, request: Request, file: UploadFile = File(...), customer_id: str = Depends(staff_id)
):
    limit(request, "customer-attachments", 15, subject=customer_id)
    tenant_id, conv_id = _owned_conversation(customer_id, conversation_id)
    with transaction(tenant_id, customer=customer_id) as db:
        row = db.scalar(
            select(Conversation)
            .where(Conversation.id == conv_id, Conversation.customer_user_id == customer_id)
            .with_for_update()
        )
        name, kind, data = load_upload(file, attachment=True)
        stored = store_blob(tenant_id, "attachments", kind, data)
        message = Message(
            tenant_id=tenant_id,
            conversation_id=conv_id,
            sender_user_id=customer_id,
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
        notify(db, tenant_id, "new_message", f"{row.customer_name} sent an attachment", conv_id)
        db.add(message)
        db.flush()
        return message_view(message)


@router.get("/conversations/{conversation_id}/attachments/{message_id}")
def download_conversation_attachment(conversation_id: str, message_id: str, customer_id: str = Depends(staff_id)):
    tenant_id, conv_id = _owned_conversation(customer_id, conversation_id)
    with transaction(tenant_id, customer=customer_id) as db:
        return download(db, tenant_id, conv_id, message_id)


@router.get("/tickets")
def list_tickets(
    q: str = Query("", max_length=120),
    status: Status | None = None,
    business_code: str = Query("", max_length=60),
    offset: int = Query(0, ge=0),
    customer_id: str = Depends(staff_id),
):
    with transaction(customer=customer_id) as db:
        statement = select(Ticket).where(Ticket.customer_user_id == customer_id)
        if status:
            statement = statement.where(Ticket.status == status)
        if business_code.strip():
            biz = db.scalar(select(Business).where(Business.code == business_code.strip().lower()))
            if not biz:
                return []
            statement = statement.where(Ticket.tenant_id == biz.id)
        if q.strip():
            term = q.strip()
            clean_ref = term.upper().removeprefix("TKT-").removeprefix("#").lower()
            statement = statement.where(
                or_(
                    Ticket.title.icontains(term, autoescape=True),
                    Ticket.description.icontains(term, autoescape=True),
                    Ticket.id.icontains(clean_ref, autoescape=True),
                )
            )
        rows = list(db.scalars(statement.order_by(Ticket.updated_at.desc()).offset(offset).limit(60)))
        tenant_ids = {row.tenant_id for row in rows}
        businesses = (
            {b.id: b for b in db.scalars(select(Business).where(Business.id.in_(tenant_ids)))}
            if tenant_ids
            else {}
        )
        return [
            {
                **ticket_view(row),
                "business_name": businesses[row.tenant_id].name if row.tenant_id in businesses else "Business",
                "business_code": businesses[row.tenant_id].code if row.tenant_id in businesses else "",
            }
            for row in rows
        ]


@router.post("/businesses/{code}/tickets", status_code=201)
def create_customer_ticket(code: str, data: CustomerTicketCreate, request: Request, customer_id: str = Depends(staff_id)):
    limit(request, "customer-ticket-create", 12, subject=customer_id)
    with transaction() as db:
        business = business_by_code(db, code)
        require_support_channel(business, "tickets")
        user = db.get(User, customer_id)
        tenant_id, user_name, user_email = business.id, user.name, user.email
    with transaction(tenant_id, customer=customer_id) as db:
        conversation = None
        if data.conversation_id:
            conversation = db.scalar(
                select(Conversation).where(
                    Conversation.id == data.conversation_id,
                    Conversation.tenant_id == tenant_id,
                    Conversation.customer_user_id == customer_id,
                )
            )
            if not conversation:
                raise HTTPException(404, "Conversation not found")
        if not conversation:
            conversation = Conversation(
                tenant_id=tenant_id,
                customer_user_id=customer_id,
                customer_name=user_name,
                customer_email=user_email,
                channel="ticket",
                subject=data.title,
                mode="human",
            )
            db.add(conversation)
            db.flush()
            db.add(
                Message(
                    tenant_id=tenant_id,
                    conversation_id=conversation.id,
                    sender_user_id=customer_id,
                    role="customer",
                    body=f"[{data.title}] {data.description}",
                )
            )
        from .schemas import TicketDetails
        details = TicketDetails(
            title=data.title, description=data.description, category=data.category, priority=data.priority
        )
        ticket, dup = create_ticket(db, conversation, details, actor="customer")
        if dup:
            ticket = Ticket(
                tenant_id=tenant_id,
                conversation_id=conversation.id,
                customer_user_id=customer_id,
                **details.model_dump(),
            )
            db.add(ticket)
            db.flush()
            activity(db, ticket, "customer", "created", "Customer submitted support ticket")
            notify(
                db, tenant_id, "urgent_ticket" if ticket.priority == "urgent" else "new_ticket",
                "Urgent support ticket" if ticket.priority == "urgent" else "New support ticket", ticket.id,
            )
        return {**ticket_view(ticket), "business_code": code.strip().lower()}


@router.get("/tickets/{ticket_id}")
def get_ticket(ticket_id: str, customer_id: str = Depends(staff_id)):
    tenant_id, tid = _owned_ticket(customer_id, ticket_id)
    with transaction(tenant_id, customer=customer_id) as db:
        row = db.scalar(select(Ticket).where(Ticket.id == tid, Ticket.customer_user_id == customer_id))
        business = db.get(Business, tenant_id)
        activities = db.scalars(
            select(Activity)
            .where(Activity.tenant_id == tenant_id, Activity.ticket_id == tid, Activity.kind != "note")
            .order_by(Activity.created_at.desc())
            .limit(100)
        )
        return {
            **ticket_view(row),
            "business": public_directory_card(business) if business else None,
            "messages": timeline(db, tenant_id, row.conversation_id),
            "activity": [
                {"id": item.id, "kind": item.kind, "body": item.body, "created_at": item.created_at}
                for item in activities
            ],
        }


@router.post("/tickets/{ticket_id}/messages", status_code=201)
def reply_to_ticket(ticket_id: str, data: Chat, request: Request, customer_id: str = Depends(staff_id)):
    limit(request, "customer-ticket-reply", 20, subject=customer_id)
    tenant_id, tid = _owned_ticket(customer_id, ticket_id)
    with transaction(tenant_id, customer=customer_id) as db:
        ticket = db.scalar(
            select(Ticket).where(Ticket.id == tid, Ticket.customer_user_id == customer_id).with_for_update()
        )
        conv = db.scalar(
            select(Conversation).where(Conversation.id == ticket.conversation_id, Conversation.tenant_id == tenant_id).with_for_update()
        )
        message = Message(
            tenant_id=tenant_id,
            conversation_id=conv.id,
            sender_user_id=customer_id,
            role="customer",
            body=data.body,
        )
        db.add(message)
        conv.unread = True
        conv.updated_at = now()
        if ticket.status == Status.waiting:
            ticket.status = Status.awaiting_business
        activity(db, ticket, "customer", "customer_update", data.body)
        notify(
            db, tenant_id, "ticket_update",
            f"Customer replied on {ticket_reference(ticket.id)}", ticket.id,
            user_id=ticket.assignee_id,
        )
        db.flush()
        return message_view(message)


class TicketConfirmation(BaseModel):
    status: Literal[Status.confirm_resolution, Status.confirm_closure]
    accepted: bool


@router.post("/tickets/{ticket_id}/confirmation")
def confirm_ticket(ticket_id: str, data: TicketConfirmation, customer_id: str = Depends(staff_id)):
    tenant_id, tid = _owned_ticket(customer_id, ticket_id)
    with transaction(tenant_id, customer=customer_id) as db:
        ticket = db.scalar(select(Ticket).where(
            Ticket.id == tid, Ticket.customer_user_id == customer_id,
        ).with_for_update())
        if ticket is None:
            raise HTTPException(404, "Ticket not found")
        if ticket.status != data.status:
            raise HTTPException(409, "This confirmation request has changed. Open the ticket again.")
        ticket.status = CONFIRMATION_TARGETS[data.status] if data.accepted else Status.awaiting_business
        if data.accepted:
            resolve_escalation(db, ticket)
        message = (f"Customer confirmed the ticket can be marked {ticket.status}" if data.accepted else
                   "Customer still needs help with this ticket")
        activity(db, ticket, "customer", "ticket_update", message)
        notify(db, tenant_id, "ticket_update", f"{message} · {ticket_reference(tid)}", tid,
               user_id=ticket.assignee_id)
        db.flush()
        return ticket_view(ticket)


@router.post("/tickets/{ticket_id}/reopen")
def reopen_ticket(ticket_id: str, customer_id: str = Depends(staff_id)):
    tenant_id, tid = _owned_ticket(customer_id, ticket_id)
    with transaction(tenant_id, customer=customer_id) as db:
        ticket = db.scalar(
            select(Ticket).where(Ticket.id == tid, Ticket.customer_user_id == customer_id).with_for_update()
        )
        if ticket.status not in (Status.resolved, Status.closed):
            raise HTTPException(409, "Only resolved or closed tickets can be reopened")
        ticket.status = Status.reopened
        activity(db, ticket, "customer", "reopened", "Customer reopened the ticket")
        notify(
            db, tenant_id, "ticket_reopened",
            f"Ticket {ticket_reference(ticket.id)} was reopened", ticket.id,
            user_id=ticket.assignee_id,
        )
        return ticket_view(ticket)


@router.post("/tickets/{ticket_id}/feedback")
def submit_feedback(ticket_id: str, data: CustomerFeedback, customer_id: str = Depends(staff_id)):
    tenant_id, tid = _owned_ticket(customer_id, ticket_id)
    with transaction(tenant_id, customer=customer_id) as db:
        ticket = db.scalar(
            select(Ticket).where(Ticket.id == tid, Ticket.customer_user_id == customer_id).with_for_update()
        )
        ticket.satisfaction_rating = data.rating
        ticket.satisfaction_comment = data.comment.strip()
        activity(db, ticket, "customer", "feedback", f"Rated {data.rating}/5")
        return ticket_view(ticket)


@router.post("/tickets/{ticket_id}/attachments", status_code=201)
def attach_ticket_file(
    ticket_id: str, request: Request, file: UploadFile = File(...), customer_id: str = Depends(staff_id)
):
    limit(request, "customer-ticket-attach", 15, subject=customer_id)
    tenant_id, tid = _owned_ticket(customer_id, ticket_id)
    with transaction(tenant_id, customer=customer_id) as db:
        ticket = db.scalar(select(Ticket).where(Ticket.id == tid, Ticket.customer_user_id == customer_id))
        conv = db.scalar(select(Conversation).where(Conversation.id == ticket.conversation_id).with_for_update())
        name, kind, data = load_upload(file, attachment=True)
        stored = store_blob(tenant_id, "attachments", kind, data)
        message = Message(
            tenant_id=tenant_id,
            conversation_id=conv.id,
            sender_user_id=customer_id,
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
        conv.unread = True
        conv.updated_at = now()
        db.add(message)
        notify(db, tenant_id, "ticket_update", f"Customer attached {name} to {ticket_reference(ticket.id)}", ticket.id,
               user_id=ticket.assignee_id)
        db.flush()
        return message_view(message)


@router.get("/calls")
def list_calls(customer_id: str = Depends(staff_id)):
    with transaction(customer=customer_id) as db:
        rows = list(
            db.scalars(
                select(CallRequest)
                .where(CallRequest.customer_user_id == customer_id)
                .order_by(CallRequest.created_at.desc())
                .limit(60)
            )
        )
        tenant_ids = {r.tenant_id for r in rows}
        businesses = (
            {b.id: b for b in db.scalars(select(Business).where(Business.id.in_(tenant_ids)))}
            if tenant_ids
            else {}
        )
        return [
            {
                **call_view(row),
                "business_name": businesses[row.tenant_id].name if row.tenant_id in businesses else "Business",
                "business_code": businesses[row.tenant_id].code if row.tenant_id in businesses else "",
            }
            for row in rows
        ]


@router.post("/businesses/{code}/calls", status_code=201)
def request_call(code: str, data: CallCreate, request: Request, customer_id: str = Depends(staff_id)):
    limit(request, "customer-call-create", 10, subject=customer_id)
    with transaction() as db:
        business = business_by_code(db, code)
        require_support_channel(business, "calls")
        user = db.get(User, customer_id)
        tenant_id, user_name, user_email, user_phone = business.id, user.name, user.email, user.phone
    with transaction(tenant_id, customer=customer_id) as db:
        if data.conversation_id:
            conv = db.scalar(
                select(Conversation).where(
                    Conversation.id == data.conversation_id,
                    Conversation.tenant_id == tenant_id,
                    Conversation.customer_user_id == customer_id,
                )
            )
            if not conv:
                raise HTTPException(404, "Conversation not found")
        if data.ticket_id:
            tkt = db.scalar(
                select(Ticket).where(
                    Ticket.id == data.ticket_id,
                    Ticket.tenant_id == tenant_id,
                    Ticket.customer_user_id == customer_id,
                )
            )
            if not tkt:
                raise HTTPException(404, "Ticket not found")
        call = CallRequest(
            tenant_id=tenant_id,
            customer_user_id=customer_id,
            customer_name=user_name,
            customer_email=user_email,
            customer_phone=data.customer_phone.strip() or user_phone,
            conversation_id=data.conversation_id,
            ticket_id=data.ticket_id,
            topic=data.topic,
            notes=data.notes.strip(),
            preferred_time=data.preferred_time.strip(),
            status="requested",
        )
        db.add(call)
        db.flush()
        notify(db, tenant_id, "call_request", f"Support call requested: {data.topic[:80]}", call.id)
        return {**call_view(call), "business_code": code.strip().lower()}


@router.post("/calls/{call_id}/cancel")
def cancel_call(call_id: str, customer_id: str = Depends(staff_id)):
    with transaction(customer=customer_id) as db:
        row = db.scalar(select(CallRequest).where(CallRequest.id == call_id, CallRequest.customer_user_id == customer_id))
        if not row:
            raise HTTPException(404, "Call request not found")
        tenant_id = row.tenant_id
    with transaction(tenant_id, customer=customer_id) as db:
        call = db.scalar(
            select(CallRequest)
            .where(CallRequest.id == call_id, CallRequest.customer_user_id == customer_id)
            .with_for_update()
        )
        if call.status in ("completed", "declined", "cancelled"):
            raise HTTPException(409, "This call request can no longer be cancelled")
        call.status = "cancelled"
        notify(
            db, tenant_id, "call_cancelled",
            f"Customer cancelled call request: {call.topic[:70]}", call.id,
            user_id=call.assigned_agent_id,
        )
        return call_view(call)


@router.post("/devices", status_code=204)
def register_device(data: DeviceInput, request: Request, customer_id: str = Depends(staff_id)):
    limit(request, "customer-device", 10, subject=customer_id)
    with transaction(customer=customer_id) as db:
        insert = postgres_insert if db.bind.dialect.name == "postgresql" else sqlite_insert
        db.execute(insert(CustomerDevice).values(user_id=customer_id, token=data.token).on_conflict_do_nothing())


@router.delete("/devices", status_code=204)
def unregister_device(data: DeviceInput, customer_id: str = Depends(staff_id)):
    with transaction(customer=customer_id) as db:
        device = db.get(CustomerDevice, (customer_id, data.token))
        if device:
            db.delete(device)


@router.get("/notifications")
def list_notifications(customer_id: str = Depends(staff_id)):
    with transaction(customer=customer_id) as db:
        rows = list(
            db.scalars(
                select(Notification)
                .where(Notification.user_id == customer_id, Notification.audience == "customer")
                .order_by(Notification.created_at.desc())
                .limit(100)
            )
        )
        tenant_ids = {r.tenant_id for r in rows}
        businesses = (
            {b.id: b.name for b in db.scalars(select(Business).where(Business.id.in_(tenant_ids)))}
            if tenant_ids
            else {}
        )
        return [
            {
                "id": row.id,
                "kind": row.kind,
                "title": row.title,
                "resource_id": row.resource_id,
                "link": row.link,
                "read": row.read,
                "business_name": businesses.get(row.tenant_id, ""),
                "created_at": row.created_at,
            }
            for row in rows
        ]


@router.post("/notifications/{notification_id}/read", status_code=204)
def read_notification(notification_id: str, customer_id: str = Depends(staff_id)):
    with transaction(customer=customer_id) as db:
        row = db.scalar(
            select(Notification).where(
                Notification.id == notification_id,
                Notification.user_id == customer_id,
                Notification.audience == "customer",
            )
        )
        if not row:
            raise HTTPException(404, "Notification not found")
        row.read = True
