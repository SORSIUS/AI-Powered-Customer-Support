import secrets
from collections import Counter
from datetime import timedelta
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Request, Response, UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.orm import defer

from .agents import AgentRun
from .auth import link_for, send_link, workspace_info
from .config import settings
from .models import (
    Activity, AssistantConfig, AuditLog, BusinessInvitation, CallRequest, Conversation, CustomerNote,
    Device, Document, Escalation, Execution, Member, Message, Notification, Preference, Ticket, ToolCall,
    User, VectorCleanup, now,
)
from .rag import document_bytes, load_upload, retrieve, stage_document
from .schemas import (
    Article, Assistant, BusinessUpdate, CallPatch, CallStatus, Chat, DeviceInput, Invite, Note,
    NotifyPreference, OwnershipTransfer, Priority, RoleUpdate, Status, TicketDetails, TicketPatch,
)
from .security import Scope, digest, limit, staff_scope, ticket_reference
from .storage import queue_blob_cleanup, read_blob, store_blob
from .support import (
    ACTIVE, CONFIRMATION_REQUESTS, CONFIRMATION_TARGETS, activity, audit, call_view, conversation_view,
    create_ticket, find_owned, message_view, notify, notify_customer, resolve_escalation, ticket_view, view,
)

router = APIRouter(prefix="/w/{workspace_id}", tags=["Staff workspace"])
scoped = Depends(staff_scope, scope="function")
ADMIN = ("owner", "admin")


def document_view(row):
    return view(row, "name", "kind", "status", "error", "file_size", "mime_type", "storage_provider")


def assistant_for(db, tenant):
    row = db.scalar(select(AssistantConfig).where(AssistantConfig.tenant_id == tenant))
    return Assistant.model_validate(row.values if row else {})


def owned(scope, model, identifier, *, lock=False):
    return find_owned(scope.db, model, scope.business.id, identifier, lock=lock)


def lock_conversation(scope, identifier):
    return owned(scope, Conversation, identifier, lock=True)


@router.get("/overview")
def overview(scope: Scope = scoped):
    db, tenant = scope.db, scope.business.id
    groups = db.execute(select(Ticket.status, Ticket.category, Ticket.priority, func.count())
                        .where(Ticket.tenant_id == tenant).group_by(Ticket.status, Ticket.category, Ticket.priority))
    statuses, categories, priorities = Counter(), Counter(), Counter()
    for status, category, priority, count in groups:
        statuses[status] += count
        categories[category] += count
        priorities[priority] += count
    documents = dict(db.execute(select(Document.status, func.count()).where(
        Document.tenant_id == tenant).group_by(Document.status)).all())
    modes = dict(db.execute(select(Conversation.outcome, func.count()).where(
        Conversation.tenant_id == tenant, Conversation.mode != "preview").group_by(Conversation.outcome)).all())
    addressed = sum(modes.get(key, 0) for key in ("grounded", "ticket", "escalated"))
    recent = db.scalars(select(Ticket).where(Ticket.tenant_id == tenant).order_by(Ticket.updated_at.desc()).limit(8))
    unassigned = db.scalar(select(func.count()).where(
        Ticket.tenant_id == tenant, Ticket.assignee_id.is_(None), Ticket.status.in_(ACTIVE)
    )) or 0
    active_convs = db.scalar(select(func.count()).where(
        Conversation.tenant_id == tenant, Conversation.mode != "preview", Conversation.unread.is_(True)
    )) or 0
    pending_calls = db.scalar(select(func.count()).where(
        CallRequest.tenant_id == tenant, CallRequest.status.in_(("requested", "accepted", "scheduled"))
    )) or 0
    avg_sat = db.scalar(select(func.avg(Ticket.satisfaction_rating)).where(
        Ticket.tenant_id == tenant, Ticket.satisfaction_rating.is_not(None)
    ))
    convs = list(db.scalars(select(Conversation).where(
        Conversation.tenant_id == tenant, Conversation.mode != "preview"
    )))
    customer_keys = {f"u:{c.customer_user_id}" if c.customer_user_id else f"c:{c.id}" for c in convs}
    return {
        "conversations": sum(modes.values()),
        "tickets": sum(statuses.values()),
        "statuses": statuses,
        "categories": categories,
        "priorities": priorities,
        "documents": documents,
        "outcomes": modes,
        "ai_resolution_rate": round(modes.get("grounded", 0) / addressed, 3) if addressed else None,
        "recent": [ticket_view(row) for row in recent],
        "customers": len(customer_keys),
        "unassigned_tickets": unassigned,
        "active_conversations": active_convs,
        "pending_calls": pending_calls,
        "avg_satisfaction": round(float(avg_sat), 2) if avg_sat is not None else None,
    }


@router.get("/business")
def get_business(scope: Scope = scoped):
    return {**workspace_info(scope.business), "role": scope.role}


@router.patch("/business")
def edit_business(data: BusinessUpdate, scope: Scope = scoped):
    scope.require(*ADMIN)
    for key, value in data.model_dump(mode="json", exclude_unset=True).items():
        setattr(scope.business, key, value)
    audit(scope.db, scope.business.id, scope.user_id, "business.updated", "business", scope.business.id, "Updated business profile")
    return workspace_info(scope.business)


@router.get("/team")
def team(scope: Scope = scoped):
    rows = scope.db.execute(select(Member, User).join(User, User.id == Member.user_id)
                            .where(Member.tenant_id == scope.business.id).order_by(User.name))
    return [{"id": member.id, "user_id": user.id, "name": user.name,
             "email": user.email, "role": member.role} for member, user in rows]


@router.get("/team/invitations")
def list_invitations(scope: Scope = scoped):
    scope.require(*ADMIN)
    rows = scope.db.scalars(
        select(BusinessInvitation)
        .where(
            BusinessInvitation.tenant_id == scope.business.id,
            BusinessInvitation.revoked.is_(False),
            BusinessInvitation.expires_at > now(),
        )
        .order_by(BusinessInvitation.created_at.desc())
        .limit(50)
    )
    return [
        {
            "id": inv.id,
            "email": inv.email,
            "role": inv.role,
            "code_hint": inv.code_hint,
            "expires_at": inv.expires_at,
            "accepted_at": inv.accepted_at,
            "created_at": inv.created_at,
        }
        for inv in rows
    ]


@router.post("/team/invite", status_code=201)
def invite(data: Invite, request: Request, tasks: BackgroundTasks, scope: Scope = scoped):
    scope.require(*ADMIN)
    limit(request, "invite", 12, subject=scope.user_id)
    if data.role == "admin":
        scope.require("owner")
    raw = secrets.token_urlsafe(24)
    email = data.email.strip().lower()
    inv = BusinessInvitation(
        tenant_id=scope.business.id,
        email=email,
        role=data.role,
        code_digest=digest(raw),
        code_hint=f"{raw[:4]}…{raw[-4:]}",
        created_by=scope.user_id,
        expires_at=now() + timedelta(hours=data.expires_in_hours),
    )
    scope.db.add(inv)
    scope.db.flush()
    audit(scope.db, scope.business.id, scope.user_id, "member.invited", "invitation", inv.id,
          f"Invited {email or 'link holder'} as {data.role}")
    url = link_for("join", raw)
    if email and settings().smtp_host and settings().smtp_from:
        tasks.add_task(send_link, email, f"Join {scope.business.name} on Relaydesk", url)
    return {"id": inv.id, "link": url, "code": raw, "expires_at": inv.expires_at}


@router.delete("/team/invitations/{invite_id}", status_code=204)
def revoke_invitation(invite_id: str, scope: Scope = scoped):
    scope.require(*ADMIN)
    inv = owned(scope, BusinessInvitation, invite_id, lock=True)
    inv.revoked = True
    audit(scope.db, scope.business.id, scope.user_id, "invitation.revoked", "invitation", inv.id, "Revoked workspace invitation")


@router.patch("/team/{member_id}")
def edit_role(member_id: str, data: RoleUpdate, scope: Scope = scoped):
    scope.require("owner")
    member = scope.db.scalar(select(Member).where(Member.id == member_id, Member.tenant_id == scope.business.id))
    if not member or member.role == "owner":
        raise HTTPException(404, "Editable member not found")
    member.role = data.role
    audit(scope.db, scope.business.id, scope.user_id, "member.role_updated", "member", member.id, f"Role set to {data.role}")
    return {"id": member.id, "role": member.role}


@router.post("/team/transfer-ownership", status_code=204)
def transfer_ownership(data: OwnershipTransfer, scope: Scope = scoped):
    scope.require("owner")
    current_owner = scope.db.scalar(
        select(Member).where(Member.tenant_id == scope.business.id, Member.user_id == scope.user_id).with_for_update()
    )
    target = scope.db.scalar(
        select(Member).where(Member.tenant_id == scope.business.id, Member.id == data.member_id).with_for_update()
    )
    if not target or target.user_id == scope.user_id:
        raise HTTPException(404, "Target member not found")
    current_owner.role = "admin"
    target.role = "owner"
    audit(scope.db, scope.business.id, scope.user_id, "business.ownership_transferred", "member", target.id,
          f"Transferred ownership to user {target.user_id}")


@router.delete("/team/{member_id}", status_code=204)
def remove_member(member_id: str, scope: Scope = scoped):
    scope.require("owner")
    member = scope.db.scalar(select(Member).where(Member.id == member_id, Member.tenant_id == scope.business.id)
                             .with_for_update())
    if not member or member.role == "owner":
        raise HTTPException(404, "Removable member not found")
    tenant = scope.business.id
    for ticket in scope.db.scalars(select(Ticket).where(Ticket.tenant_id == tenant, Ticket.assignee_id == member.user_id)):
        ticket.assignee_id = None
        activity(scope.db, ticket, scope.user_id, "assignment", "Assignee removed from workspace")
    for device in scope.db.scalars(select(Device).where(Device.tenant_id == tenant, Device.user_id == member.user_id)):
        scope.db.delete(device)
    audit(scope.db, tenant, scope.user_id, "member.removed", "member", member.id, f"Removed member {member.user_id}")
    scope.db.delete(member)


@router.get("/assistant")
def get_assistant(scope: Scope = scoped):
    return assistant_for(scope.db, scope.business.id)


@router.put("/assistant")
def update_assistant(data: Assistant, scope: Scope = scoped):
    scope.require(*ADMIN)
    from sqlalchemy.dialects.postgresql import insert as pg_insert
    from sqlalchemy.dialects.sqlite import insert as sqlite_insert

    insert = pg_insert if scope.db.bind.dialect.name == "postgresql" else sqlite_insert
    table = AssistantConfig.__table__
    scope.db.execute(insert(table).values(tenant_id=scope.business.id, values=data.model_dump())
                     .on_conflict_do_update(index_elements=[table.c.tenant_id],
                                            set_={"values": data.model_dump(), "updated_at": func.now()}))
    audit(scope.db, scope.business.id, scope.user_id, "assistant.updated", "assistant", scope.business.id, "Updated AI assistant settings")
    return data


@router.post("/assistant/test")
def test_assistant(data: Note, request: Request, scope: Scope = scoped):
    limit(request, "preview", 10, subject=scope.user_id)
    conversation = Conversation(tenant_id=scope.business.id, mode="preview", customer_name="Assistant preview")
    scope.db.add(conversation)
    scope.db.flush()
    return AgentRun(scope.db, conversation, Chat(body=data.body), [], assistant_for(scope.db, scope.business.id), preview=True).run()


@router.get("/executions")
def executions(scope: Scope = scoped):
    db, tenant = scope.db, scope.business.id
    rows = list(db.scalars(select(Execution).where(Execution.tenant_id == tenant)
                          .order_by(Execution.created_at.desc()).limit(80)))
    logs = {}
    if rows:
        for call in db.scalars(select(ToolCall).where(ToolCall.tenant_id == tenant,
                   ToolCall.execution_id.in_([row.id for row in rows])).order_by(ToolCall.created_at, ToolCall.id)):
            logs.setdefault(call.execution_id, []).append(view(call, "name", "outcome"))
    return [{**view(row, "conversation_id", "route", "status"), "tools": logs.get(row.id, [])} for row in rows]


@router.get("/documents")
def list_documents(scope: Scope = scoped):
    rows = scope.db.scalars(select(Document).options(defer(Document.data))
                            .where(Document.tenant_id == scope.business.id)
                            .order_by(Document.updated_at.desc()).limit(250))
    return [document_view(row) for row in rows]


@router.post("/documents", status_code=202)
def upload_document(request: Request, file: UploadFile = File(...), scope: Scope = scoped):
    scope.require(*ADMIN)
    limit(request, "docs", 15, subject=scope.user_id)
    doc = stage_document(scope.db, scope.business.id, *load_upload(file))
    audit(scope.db, scope.business.id, scope.user_id, "document.uploaded", "document", doc.id, f"Uploaded {doc.name}")
    return document_view(doc)


@router.post("/articles", status_code=202)
def article(data: Article, scope: Scope = scoped):
    scope.require(*ADMIN)
    doc = stage_document(scope.db, scope.business.id, data.title, data.kind, f"{data.title}\n\n{data.content}".encode())
    audit(scope.db, scope.business.id, scope.user_id, "article.created", "document", doc.id, f"Created {doc.name}")
    return document_view(doc)


@router.get("/articles/{document_id}")
def get_article(document_id: str, scope: Scope = scoped):
    row = owned(scope, Document, document_id)
    if row.kind not in ("faq", "article"):
        raise HTTPException(404, "Article not found")
    return {"title": row.name, "kind": row.kind, "content": document_bytes(row).decode().partition("\n\n")[2]}


@router.put("/articles/{document_id}", status_code=202)
def edit_article(document_id: str, data: Article, scope: Scope = scoped):
    scope.require(*ADMIN)
    row = owned(scope, Document, document_id, lock=True)
    if row.kind not in ("faq", "article"):
        raise HTTPException(404, "Article not found")
    return document_view(stage_document(scope.db, scope.business.id, data.title, data.kind,
                                        f"{data.title}\n\n{data.content}".encode(), row))


@router.put("/documents/{document_id}", status_code=202)
def replace_document(document_id: str, file: UploadFile = File(...), scope: Scope = scoped):
    scope.require(*ADMIN)
    row = owned(scope, Document, document_id, lock=True)
    return document_view(stage_document(scope.db, scope.business.id, *load_upload(file), existing=row))


@router.post("/documents/{document_id}/retry", status_code=202)
def retry_document(document_id: str, scope: Scope = scoped):
    scope.require(*ADMIN)
    row = owned(scope, Document, document_id, lock=True)
    if row.status in ("pending", "processing"):
        raise HTTPException(409, "Document processing is already queued")
    return document_view(stage_document(scope.db, scope.business.id, row.name, row.kind, document_bytes(row), row))


@router.delete("/documents/{document_id}", status_code=204)
def delete_document(document_id: str, scope: Scope = scoped):
    scope.require(*ADMIN)
    row = owned(scope, Document, document_id, lock=True)
    provider, key = row.storage_provider, row.storage_key
    scope.db.add(VectorCleanup(tenant_id=scope.business.id, document_id=row.id))
    audit(scope.db, scope.business.id, scope.user_id, "document.deleted", "document", row.id, f"Deleted {row.name}")
    scope.db.delete(row)
    queue_blob_cleanup(scope.db, scope.business.id, provider, key)


@router.get("/knowledge/search")
def search(request: Request, q: str = Query(min_length=2, max_length=600), scope: Scope = scoped):
    limit(request, "kb-search", 18, subject=scope.user_id)
    try:
        return retrieve(scope.db, scope.business.id, q)
    except Exception:
        raise HTTPException(503, "Knowledge search is temporarily unavailable") from None


@router.get("/tickets")
def tickets(q: str = Query("", max_length=150), status: Status | None = None, priority: Priority | None = None,
            assigned: bool = False, active: bool = False, offset: int = Query(0, ge=0), scope: Scope = scoped):
    statement = select(Ticket).where(Ticket.tenant_id == scope.business.id)
    if q.strip():
        term = q.strip()
        clean_ref = term.upper().removeprefix("TKT-").removeprefix("ID-").removeprefix("#").lower()
        statement = statement.where(or_(
            Ticket.title.icontains(term, autoescape=True),
            Ticket.id.icontains(clean_ref, autoescape=True),
            Ticket.description.icontains(term, autoescape=True),
        ))
    if status:
        statement = statement.where(Ticket.status == status)
    if priority:
        statement = statement.where(Ticket.priority == priority)
    if assigned:
        statement = statement.where(Ticket.assignee_id == scope.user_id)
    if active:
        statement = statement.where(Ticket.status.in_(ACTIVE))
    return [ticket_view(row) for row in scope.db.scalars(statement.order_by(Ticket.updated_at.desc(), Ticket.id)
                                                           .offset(offset).limit(60))]


@router.get("/tickets/{ticket_id}")
def ticket(ticket_id: str, scope: Scope = scoped):
    row = owned(scope, Ticket, ticket_id)
    conversation = owned(scope, Conversation, row.conversation_id)
    activities = scope.db.scalars(select(Activity).where(Activity.tenant_id == scope.business.id,
                     Activity.ticket_id == row.id).order_by(Activity.created_at.desc()).limit(100))
    return {**ticket_view(row), "customer": conversation_view(conversation),
            "activity": [view(item, "actor", "kind", "body") for item in activities]}


@router.patch("/tickets/{ticket_id}")
def change_ticket(ticket_id: str, data: TicketPatch, scope: Scope = scoped):
    row = owned(scope, Ticket, ticket_id, lock=True)
    if data.status == Status.escalated and row.status != Status.escalated:
        raise HTTPException(422, "Use an escalation with a reason to escalate this ticket")
    if data.status in CONFIRMATION_TARGETS and data.status != row.status:
        raise HTTPException(422, "Request confirmation by choosing Resolved or Closed")
    status_changed = False
    for field, value in data.model_dump(exclude_unset=True).items():
        if field != "assignee_id" and value is None:
            continue
        if getattr(row, field) == value:
            continue
        if field == "assignee_id" and value:
            member = scope.db.scalar(select(Member).where(Member.tenant_id == scope.business.id, Member.user_id == value))
            if not member:
                raise HTTPException(422, "Assignee must belong to this workspace")
            notify(scope.db, scope.business.id, "assignment", "A ticket was assigned to you", row.id, user_id=value)
        if field == "priority" and value == Priority.urgent:
            notify(scope.db, scope.business.id, "urgent_ticket", "A ticket was marked urgent", row.id,
                   user_id=row.assignee_id)
        if field == "status":
            if row.customer_user_id:
                value = CONFIRMATION_REQUESTS.get(value, value)
            if value == row.status:
                continue
            status_changed = True
        setattr(row, field, value)
        activity(scope.db, row, scope.user_id, field, f"{field.replace('_', ' ')} set to {value or 'unassigned'}")
    if status_changed and row.customer_user_id:
        ref = ticket_reference(row.id)
        target = CONFIRMATION_TARGETS.get(row.status)
        title = (f"Please confirm whether {ref} can be marked {target}" if target else
                 f"Ticket {ref} is now {row.status.replace('_', ' ')}")
        notify_customer(scope.db, scope.business.id, row.customer_user_id, "ticket_status",
                        title, row.id, link=f"/customer/tickets/{row.id}")
    if row.status in CONFIRMATION_REQUESTS:
        resolve_escalation(scope.db, row)
    scope.db.flush()
    return ticket_view(row)


@router.post("/tickets/{ticket_id}/notes", status_code=201)
def add_note(ticket_id: str, data: Note, scope: Scope = scoped):
    row = owned(scope, Ticket, ticket_id, lock=True)
    activity(scope.db, row, scope.user_id, "note", data.body)
    return {"saved": True}


@router.get("/escalations")
def escalations(scope: Scope = scoped):
    statement = select(Escalation, Ticket).join(Ticket, (Ticket.id == Escalation.ticket_id) &
                  (Ticket.tenant_id == Escalation.tenant_id)).where(Escalation.tenant_id == scope.business.id)
    return [{**view(escalation, "reason", "summary", "resolved"), "ticket": ticket_view(row)}
            for escalation, row in scope.db.execute(statement.order_by(Escalation.updated_at.desc()).limit(100))]


@router.post("/tickets/{ticket_id}/escalate")
def staff_escalate(ticket_id: str, data: Note, scope: Scope = scoped):
    initial = owned(scope, Ticket, ticket_id)
    conversation = lock_conversation(scope, initial.conversation_id)
    row = owned(scope, Ticket, ticket_id, lock=True)
    existing = scope.db.scalar(select(Escalation).where(Escalation.tenant_id == scope.business.id,
                                                       Escalation.ticket_id == row.id))
    if existing:
        existing.reason, existing.resolved = data.body, False
    else:
        scope.db.add(Escalation(tenant_id=scope.business.id, ticket_id=row.id, reason=data.body,
                                summary=row.description))
    row.status = Status.escalated
    conversation.mode, conversation.outcome = "human", "escalated"
    activity(scope.db, row, scope.user_id, "escalated", data.body)
    notify(scope.db, scope.business.id, "escalation", "Conversation needs human support", row.id,
           user_id=row.assignee_id)
    scope.db.flush()
    return ticket_view(row)


@router.get("/conversations")
def conversations(q: str = Query("", max_length=120), mode: str = Query("", pattern="^(ai|human|)$"),
                  unread: bool = False, offset: int = Query(0, ge=0), scope: Scope = scoped):
    statement = select(Conversation).where(Conversation.tenant_id == scope.business.id, Conversation.mode != "preview")
    if mode:
        statement = statement.where(Conversation.mode == mode)
    if unread:
        statement = statement.where(Conversation.unread.is_(True))
    if q:
        statement = statement.where(or_(Conversation.customer_name.icontains(q, autoescape=True),
                                        Conversation.customer_email.icontains(q, autoescape=True),
                                        select(Message.id).where(Message.tenant_id == scope.business.id,
                                            Message.conversation_id == Conversation.id,
                                            Message.body.icontains(q, autoescape=True)).exists()))
    return [conversation_view(row) for row in scope.db.scalars(statement
                .order_by(Conversation.updated_at.desc(), Conversation.id).offset(offset).limit(60))]


def timeline(db, tenant, conversation, offset=0):
    result = list(db.scalars(select(Message).options(defer(Message.attachment)).where(
        Message.tenant_id == tenant, Message.conversation_id == conversation,
    ).order_by(Message.created_at.desc(), Message.id.desc()).offset(offset).limit(100)))
    return [message_view(message) for message in reversed(result)]


@router.get("/conversations/{conversation_id}")
def conversation(conversation_id: str, offset: int = Query(0, ge=0), scope: Scope = scoped):
    row = owned(scope, Conversation, conversation_id)
    return {**conversation_view(row), "messages": timeline(scope.db, scope.business.id, row.id, offset)}


@router.post("/conversations/{conversation_id}/read", status_code=204)
def mark_read(conversation_id: str, scope: Scope = scoped):
    lock_conversation(scope, conversation_id).unread = False


@router.post("/conversations/{conversation_id}/tickets", status_code=201)
def ticket_from_conversation(conversation_id: str, data: TicketDetails, scope: Scope = scoped):
    row = lock_conversation(scope, conversation_id)
    if row.mode == "preview":
        raise HTTPException(404, "Conversation not found")
    ticket, duplicate = create_ticket(scope.db, row, data, actor=scope.user_id)
    return {**ticket_view(ticket), "duplicate": duplicate}


@router.post("/conversations/{conversation_id}/takeover", status_code=204)
def takeover(conversation_id: str, scope: Scope = scoped):
    row = lock_conversation(scope, conversation_id)
    if row.mode == "preview":
        raise HTTPException(404, "Conversation not found")
    if row.mode != "human":
        row.mode, row.outcome = "human", "human"
        scope.db.add(Message(tenant_id=scope.business.id, conversation_id=row.id, sender_user_id=scope.user_id,
                             role="system", body="A support representative has joined the conversation."))
        notify_customer(scope.db, scope.business.id, row.customer_user_id, "agent_joined",
                        f"A support agent at {scope.business.name} joined your chat", row.id,
                        link=f"/customer/conversations/{row.id}")


@router.post("/conversations/{conversation_id}/messages", status_code=201)
def reply(conversation_id: str, data: Note, scope: Scope = scoped):
    row = lock_conversation(scope, conversation_id)
    if row.mode != "human":
        raise HTTPException(409, "Take over the conversation before replying")
    message = Message(tenant_id=scope.business.id, conversation_id=row.id, sender_user_id=scope.user_id,
                      role="human", body=data.body)
    row.unread = False
    row.updated_at = now()
    scope.db.add(message)
    notify_customer(scope.db, scope.business.id, row.customer_user_id, "business_reply",
                    f"New reply from {scope.business.name}", row.id,
                    link=f"/customer/conversations/{row.id}")
    scope.db.flush()
    return message_view(message)


@router.post("/conversations/{conversation_id}/attachments", status_code=201)
def attach(conversation_id: str, request: Request, file: UploadFile = File(...), scope: Scope = scoped):
    row = lock_conversation(scope, conversation_id)
    limit(request, "staff-attachments", 20, subject=scope.user_id)
    if row.mode != "human":
        raise HTTPException(409, "Take over the conversation before replying")
    name, kind, data = load_upload(file, attachment=True)
    stored = store_blob(scope.business.id, "attachments", kind, data)
    message = Message(
        tenant_id=scope.business.id,
        conversation_id=row.id,
        sender_user_id=scope.user_id,
        role="human",
        body=name,
        attachment_name=name,
        attachment=stored["data"],
        storage_provider=stored["storage_provider"],
        storage_key=stored["storage_key"],
        mime_type=stored["mime_type"],
        file_size=stored["file_size"],
        checksum=stored["checksum"],
    )
    scope.db.add(message)
    notify_customer(scope.db, scope.business.id, row.customer_user_id, "business_reply",
                    f"{scope.business.name} sent an attachment", row.id,
                    link=f"/customer/conversations/{row.id}")
    scope.db.flush()
    return message_view(message)


def download(db, tenant, conversation_id, message_id):
    row = db.scalar(select(Message).where(Message.tenant_id == tenant, Message.conversation_id == conversation_id,
                                        Message.id == message_id, Message.attachment_name.is_not(None)))
    if not row:
        raise HTTPException(404, "Attachment not found")
    payload = read_blob(row.storage_provider, row.storage_key, row.attachment)
    return Response(payload, media_type="application/octet-stream",
                    headers={"Content-Disposition": "attachment; filename*=UTF-8''" + quote(row.attachment_name, safe=""),
                             "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})


@router.get("/conversations/{conversation_id}/attachments/{message_id}")
def staff_download(conversation_id: str, message_id: str, scope: Scope = scoped):
    return download(scope.db, scope.business.id, conversation_id, message_id)


def _customer_key(customer_user_id: str | None, conversation_id: str) -> str:
    return f"u:{customer_user_id}" if customer_user_id else f"c:{conversation_id}"


@router.get("/customers")
def list_customers(q: str = Query("", max_length=120), scope: Scope = scoped):
    db, tenant = scope.db, scope.business.id
    convs = list(db.scalars(select(Conversation).where(
        Conversation.tenant_id == tenant, Conversation.mode != "preview"
    ).order_by(Conversation.updated_at.desc())))
    tickets_list = list(db.scalars(select(Ticket).where(Ticket.tenant_id == tenant)))
    calls_list = list(db.scalars(select(CallRequest).where(CallRequest.tenant_id == tenant)))

    user_ids = {c.customer_user_id for c in convs if c.customer_user_id} | {t.customer_user_id for t in tickets_list if t.customer_user_id} | {c.customer_user_id for c in calls_list if c.customer_user_id}
    users = {u.id: u for u in db.scalars(select(User).where(User.id.in_(user_ids)))} if user_ids else {}

    records: dict[str, dict] = {}
    for c in convs:
        key = _customer_key(c.customer_user_id, c.id)
        u = users.get(c.customer_user_id) if c.customer_user_id else None
        entry = records.setdefault(key, {
            "customer_key": key,
            "user_id": c.customer_user_id,
            "name": u.name if u else c.customer_name,
            "email": u.email if u else c.customer_email,
            "phone": u.phone if u else "",
            "avatar_url": u.avatar_url if u else "",
            "first_interaction_at": c.created_at,
            "last_interaction_at": c.updated_at,
            "conversation_count": 0,
            "ticket_count": 0,
            "active_ticket_count": 0,
            "call_count": 0,
        })
        entry["conversation_count"] += 1
        if c.created_at < entry["first_interaction_at"]:
            entry["first_interaction_at"] = c.created_at
        if c.updated_at > entry["last_interaction_at"]:
            entry["last_interaction_at"] = c.updated_at

    conv_to_key = {c.id: _customer_key(c.customer_user_id, c.id) for c in convs}
    for t in tickets_list:
        key = f"u:{t.customer_user_id}" if t.customer_user_id else conv_to_key.get(t.conversation_id, f"c:{t.conversation_id}")
        u = users.get(t.customer_user_id) if t.customer_user_id else None
        entry = records.setdefault(key, {
            "customer_key": key,
            "user_id": t.customer_user_id,
            "name": u.name if u else "Customer",
            "email": u.email if u else "",
            "phone": u.phone if u else "",
            "avatar_url": u.avatar_url if u else "",
            "first_interaction_at": t.created_at,
            "last_interaction_at": t.updated_at,
            "conversation_count": 0,
            "ticket_count": 0,
            "active_ticket_count": 0,
            "call_count": 0,
        })
        entry["ticket_count"] += 1
        if t.status in ACTIVE:
            entry["active_ticket_count"] += 1
        if t.updated_at > entry["last_interaction_at"]:
            entry["last_interaction_at"] = t.updated_at

    for call in calls_list:
        key = f"u:{call.customer_user_id}" if call.customer_user_id else (conv_to_key.get(call.conversation_id) if call.conversation_id else f"call:{call.id}")
        u = users.get(call.customer_user_id) if call.customer_user_id else None
        entry = records.setdefault(key, {
            "customer_key": key,
            "user_id": call.customer_user_id,
            "name": u.name if u else call.customer_name,
            "email": u.email if u else call.customer_email,
            "phone": (u.phone if u else "") or call.customer_phone,
            "avatar_url": u.avatar_url if u else "",
            "first_interaction_at": call.created_at,
            "last_interaction_at": call.updated_at,
            "conversation_count": 0,
            "ticket_count": 0,
            "active_ticket_count": 0,
            "call_count": 0,
        })
        entry["call_count"] += 1
        if call.updated_at > entry["last_interaction_at"]:
            entry["last_interaction_at"] = call.updated_at

    items = list(records.values())
    if q.strip():
        term = q.strip().lower()
        items = [
            item for item in items
            if term in item["name"].lower() or term in item["email"].lower() or term in item["customer_key"].lower()
        ]
    items.sort(key=lambda item: item["last_interaction_at"], reverse=True)
    return items


@router.get("/customers/{customer_key}")
def get_customer_detail(customer_key: str, scope: Scope = scoped):
    db, tenant = scope.db, scope.business.id
    if customer_key.startswith("u:"):
        uid_val = customer_key[2:]
        convs = list(db.scalars(select(Conversation).where(
            Conversation.tenant_id == tenant, Conversation.customer_user_id == uid_val, Conversation.mode != "preview"
        ).order_by(Conversation.updated_at.desc())))
        t_rows = list(db.scalars(select(Ticket).where(
            Ticket.tenant_id == tenant, Ticket.customer_user_id == uid_val
        ).order_by(Ticket.updated_at.desc())))
        c_rows = list(db.scalars(select(CallRequest).where(
            CallRequest.tenant_id == tenant, CallRequest.customer_user_id == uid_val
        ).order_by(CallRequest.created_at.desc())))
        user = db.get(User, uid_val)
        if not convs and not t_rows and not c_rows:
            raise HTTPException(404, "Customer not found in this business")
        profile = {
            "customer_key": customer_key,
            "user_id": uid_val,
            "name": user.name if user else (convs[0].customer_name if convs else "Customer"),
            "email": user.email if user else (convs[0].customer_email if convs else ""),
            "phone": user.phone if user else "",
            "avatar_url": user.avatar_url if user else "",
        }
    elif customer_key.startswith("c:"):
        cid = customer_key[2:]
        conv = db.scalar(select(Conversation).where(
            Conversation.tenant_id == tenant, Conversation.id == cid, Conversation.mode != "preview"
        ))
        if not conv:
            raise HTTPException(404, "Customer not found in this business")
        convs = [conv]
        t_rows = list(db.scalars(select(Ticket).where(
            Ticket.tenant_id == tenant, Ticket.conversation_id == cid
        ).order_by(Ticket.updated_at.desc())))
        c_rows = list(db.scalars(select(CallRequest).where(
            CallRequest.tenant_id == tenant, CallRequest.conversation_id == cid
        ).order_by(CallRequest.created_at.desc())))
        profile = {
            "customer_key": customer_key,
            "user_id": None,
            "name": conv.customer_name,
            "email": conv.customer_email,
            "phone": "",
            "avatar_url": "",
        }
    else:
        raise HTTPException(404, "Customer not found in this business")

    notes = list(db.scalars(select(CustomerNote).where(
        CustomerNote.tenant_id == tenant, CustomerNote.customer_key == customer_key
    ).order_by(CustomerNote.created_at.desc()).limit(50)))

    return {
        "customer": profile,
        "tickets": [ticket_view(t) for t in t_rows],
        "conversations": [conversation_view(c) for c in convs],
        "calls": [call_view(call) for call in c_rows],
        "notes": [view(n, "author_id", "body") for n in notes],
    }


@router.post("/customers/{customer_key}/notes", status_code=201)
def add_customer_note(customer_key: str, data: Note, scope: Scope = scoped):
    # Ensure the customer belongs to this business before adding a CRM note
    get_customer_detail(customer_key, scope)
    note = CustomerNote(tenant_id=scope.business.id, customer_key=customer_key, author_id=scope.user_id, body=data.body)
    scope.db.add(note)
    scope.db.flush()
    return view(note, "author_id", "body")


@router.get("/calls")
def list_calls(status: CallStatus | None = None, scope: Scope = scoped):
    statement = select(CallRequest).where(CallRequest.tenant_id == scope.business.id)
    if status:
        statement = statement.where(CallRequest.status == status)
    return [call_view(row) for row in scope.db.scalars(statement.order_by(CallRequest.created_at.desc()).limit(80))]


@router.patch("/calls/{call_id}")
def update_call(call_id: str, data: CallPatch, scope: Scope = scoped):
    row = owned(scope, CallRequest, call_id, lock=True)
    changed_status = False
    for field, value in data.model_dump(exclude_unset=True).items():
        if field == "meeting_url" and value is not None:
            value = str(value)
        if field == "assigned_agent_id" and value:
            member = scope.db.scalar(select(Member).where(Member.tenant_id == scope.business.id, Member.user_id == value))
            if not member:
                raise HTTPException(422, "Assigned agent must belong to this workspace")
        if field == "status" and value and getattr(row, field) != value:
            changed_status = True
        setattr(row, field, value)
    if changed_status and row.customer_user_id:
        notify_customer(
            scope.db, scope.business.id, row.customer_user_id, "call_update",
            f"Support call '{row.topic[:60]}' is now {row.status.replace('_', ' ')}",
            row.id, link="/customer/calls",
        )
    scope.db.flush()
    return call_view(row)


@router.get("/audit-logs")
def get_audit_logs(scope: Scope = scoped):
    scope.require(*ADMIN)
    rows = scope.db.scalars(
        select(AuditLog).where(AuditLog.tenant_id == scope.business.id).order_by(AuditLog.created_at.desc()).limit(100)
    )
    return [view(row, "actor_id", "action", "target_type", "target_id", "summary") for row in rows]


@router.get("/notifications")
def notifications(scope: Scope = scoped):
    rows = scope.db.scalars(select(Notification).where(
        Notification.tenant_id == scope.business.id,
        Notification.user_id == scope.user_id,
        Notification.audience == "staff",
    ).order_by(Notification.created_at.desc()).limit(100))
    return [view(row, "kind", "title", "resource_id", "read") for row in rows]


@router.post("/notifications/{notification_id}/read", status_code=204)
def read_notification(notification_id: str, scope: Scope = scoped):
    row = scope.db.scalar(select(Notification).where(
        Notification.tenant_id == scope.business.id,
        Notification.user_id == scope.user_id,
        Notification.audience == "staff",
        Notification.id == notification_id,
    ))
    if not row:
        raise HTTPException(404, "Notification not found")
    row.read = True


@router.post("/devices", status_code=204)
def register_device(data: DeviceInput, scope: Scope = scoped):
    user = scope.db.get(User, scope.user_id, with_for_update=True)
    row = scope.db.scalar(select(Device).where(Device.tenant_id == scope.business.id, Device.user_id == user.id,
                                               Device.token == data.token))
    if not row:
        scope.db.add(Device(tenant_id=scope.business.id, user_id=user.id, token=data.token))


@router.delete("/devices", status_code=204)
def delete_device(data: DeviceInput, scope: Scope = scoped):
    row = scope.db.scalar(select(Device).where(Device.tenant_id == scope.business.id,
                                               Device.user_id == scope.user_id, Device.token == data.token))
    if row:
        scope.db.delete(row)


def preference(scope, lock=False):
    if lock:
        scope.db.get(User, scope.user_id, with_for_update=True)
    return scope.db.scalar(select(Preference).where(Preference.tenant_id == scope.business.id,
                                                   Preference.user_id == scope.user_id))


@router.get("/preferences")
def preferences(scope: Scope = scoped):
    row = preference(scope)
    return {"push": row.push if row else True}


@router.put("/preferences")
def edit_preferences(data: NotifyPreference, scope: Scope = scoped):
    row = preference(scope, lock=True)
    if row:
        row.push = data.push
    else:
        scope.db.add(Preference(tenant_id=scope.business.id, user_id=scope.user_id, push=data.push))
    return data
