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
    Activity, AssistantConfig, Conversation, Device, Document, Escalation, Execution, Member, Message,
    Notification, Preference, Ticket, ToolCall, User, VectorCleanup,
)
from .rag import load_upload, retrieve, stage_document
from .schemas import (
    Article, Assistant, BusinessUpdate, Chat, DeviceInput, Invite, Note, NotifyPreference,
    Priority, RoleUpdate, Status, TicketDetails, TicketPatch,
)
from .security import Scope, issue_credential, limit, staff_scope
from .support import ACTIVE, activity, conversation_view, create_ticket, find_owned, message_view, notify, ticket_view, view

router = APIRouter(prefix="/w/{workspace_id}", tags=["Staff workspace"])
scoped = Depends(staff_scope, scope="function")
ADMIN = ("owner", "admin")


def document_view(row):
    return view(row, "name", "kind", "status", "error")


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
    return {"conversations": sum(modes.values()), "tickets": sum(statuses.values()), "statuses": statuses,
            "categories": categories, "priorities": priorities, "documents": documents, "outcomes": modes,
            "ai_resolution_rate": round(modes.get("grounded", 0) / addressed, 3) if addressed else None,
            "recent": [ticket_view(row) for row in recent]}


@router.get("/business")
def get_business(scope: Scope = scoped):
    return {**workspace_info(scope.business), "role": scope.role}


@router.patch("/business")
def edit_business(data: BusinessUpdate, scope: Scope = scoped):
    scope.require(*ADMIN)
    for key, value in data.model_dump(mode="json").items():
        setattr(scope.business, key, value)
    return workspace_info(scope.business)


@router.get("/team")
def team(scope: Scope = scoped):
    rows = scope.db.execute(select(Member, User).join(User, User.id == Member.user_id)
                            .where(Member.tenant_id == scope.business.id).order_by(User.name))
    return [{"id": member.id, "user_id": user.id, "name": user.name,
             "email": user.email, "role": member.role} for member, user in rows]


@router.post("/team/invite", status_code=201)
def invite(data: Invite, request: Request, tasks: BackgroundTasks, scope: Scope = scoped):
    scope.require(*ADMIN)
    limit(request, "invite", 12, subject=scope.user_id)
    if data.role == "admin":
        scope.require("owner")
    raw = issue_credential(scope.db, "invite", timedelta(days=3), payload={
        "tenant": scope.business.id, "email": data.email.lower(), "role": data.role,
    })
    url = link_for("join", raw)
    if settings().smtp_host and settings().smtp_from:
        tasks.add_task(send_link, data.email, f"Join {scope.business.name} on Relaydesk", url)
    return {"link": url}


@router.patch("/team/{member_id}")
def edit_role(member_id: str, data: RoleUpdate, scope: Scope = scoped):
    scope.require("owner")
    member = scope.db.scalar(select(Member).where(Member.id == member_id, Member.tenant_id == scope.business.id))
    if not member or member.role == "owner":
        raise HTTPException(404, "Editable member not found")
    member.role = data.role
    return {"id": member.id, "role": member.role}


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
    return document_view(stage_document(scope.db, scope.business.id, *load_upload(file)))


@router.post("/articles", status_code=202)
def article(data: Article, scope: Scope = scoped):
    scope.require(*ADMIN)
    return document_view(stage_document(scope.db, scope.business.id, data.title, data.kind,
                                        f"{data.title}\n\n{data.content}".encode()))


@router.get("/articles/{document_id}")
def get_article(document_id: str, scope: Scope = scoped):
    row = owned(scope, Document, document_id)
    if row.kind not in ("faq", "article"):
        raise HTTPException(404, "Article not found")
    return {"title": row.name, "kind": row.kind, "content": row.data.decode().partition("\n\n")[2]}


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
    return document_view(stage_document(scope.db, scope.business.id, row.name, row.kind, row.data, row))


@router.delete("/documents/{document_id}", status_code=204)
def delete_document(document_id: str, scope: Scope = scoped):
    scope.require(*ADMIN)
    row = owned(scope, Document, document_id, lock=True)
    scope.db.add(VectorCleanup(tenant_id=scope.business.id, document_id=row.id))
    scope.db.delete(row)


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
    if q:
        statement = statement.where(or_(Ticket.title.icontains(q, autoescape=True),
                                        Ticket.id.icontains(q, autoescape=True), Ticket.description.icontains(q, autoescape=True)))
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
        setattr(row, field, value)
        activity(scope.db, row, scope.user_id, field, f"{field.replace('_', ' ')} set to {value or 'unassigned'}")
    if row.status in (Status.resolved, Status.closed):
        escalation = scope.db.scalar(select(Escalation).where(Escalation.tenant_id == scope.business.id,
                                                             Escalation.ticket_id == row.id))
        if escalation:
            escalation.resolved = True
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
        scope.db.add(Message(tenant_id=scope.business.id, conversation_id=row.id, role="system",
                             body="A support representative has joined the conversation."))


@router.post("/conversations/{conversation_id}/messages", status_code=201)
def reply(conversation_id: str, data: Note, scope: Scope = scoped):
    row = lock_conversation(scope, conversation_id)
    if row.mode != "human":
        raise HTTPException(409, "Take over the conversation before replying")
    message = Message(tenant_id=scope.business.id, conversation_id=row.id, role="human", body=data.body)
    row.unread = False
    scope.db.add(message)
    scope.db.flush()
    return message_view(message)


@router.post("/conversations/{conversation_id}/attachments", status_code=201)
def attach(conversation_id: str, request: Request, file: UploadFile = File(...), scope: Scope = scoped):
    row = lock_conversation(scope, conversation_id)
    limit(request, "staff-attachments", 20, subject=scope.user_id)
    if row.mode != "human":
        raise HTTPException(409, "Take over the conversation before replying")
    name, _, data = load_upload(file, attachment=True)
    message = Message(tenant_id=scope.business.id, conversation_id=row.id, role="human", body=name,
                      attachment_name=name, attachment=data)
    scope.db.add(message)
    scope.db.flush()
    return message_view(message)


def download(db, tenant, conversation_id, message_id):
    row = db.scalar(select(Message).where(Message.tenant_id == tenant, Message.conversation_id == conversation_id,
                                        Message.id == message_id, Message.attachment.is_not(None)))
    if not row:
        raise HTTPException(404, "Attachment not found")
    return Response(row.attachment, media_type="application/octet-stream",
                    headers={"Content-Disposition": "attachment; filename*=UTF-8''" + quote(row.attachment_name, safe=""),
                             "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})


@router.get("/conversations/{conversation_id}/attachments/{message_id}")
def staff_download(conversation_id: str, message_id: str, scope: Scope = scoped):
    return download(scope.db, scope.business.id, conversation_id, message_id)


@router.get("/notifications")
def notifications(scope: Scope = scoped):
    rows = scope.db.scalars(select(Notification).where(Notification.tenant_id == scope.business.id,
        Notification.user_id == scope.user_id).order_by(Notification.created_at.desc()).limit(100))
    return [view(row, "kind", "title", "resource_id", "read") for row in rows]


@router.post("/notifications/{notification_id}/read", status_code=204)
def read_notification(notification_id: str, scope: Scope = scoped):
    row = scope.db.scalar(select(Notification).where(Notification.tenant_id == scope.business.id,
        Notification.user_id == scope.user_id, Notification.id == notification_id))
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
