import logging

import httpx
from fastapi import HTTPException
from sqlalchemy import select

from .config import settings
from .db import set_customer
from .models import Activity, AuditLog, CustomerDevice, CustomerPreference, Device, Escalation, Member, Notification, Preference, Ticket
from .schemas import Status
from .security import ticket_reference

logger = logging.getLogger(__name__)
CONFIRMATION_TARGETS = {Status.confirm_resolution: Status.resolved, Status.confirm_closure: Status.closed}
CONFIRMATION_REQUESTS = {target: pending for pending, target in CONFIRMATION_TARGETS.items()}
ACTIVE = tuple(status for status in Status if status not in CONFIRMATION_REQUESTS)


def resolve_escalation(db, ticket):
    escalation = db.scalar(select(Escalation).where(Escalation.tenant_id == ticket.tenant_id,
                                                    Escalation.ticket_id == ticket.id))
    if escalation:
        escalation.resolved = True


def find_owned(db, model, tenant, identifier, *, lock=False):
    statement = select(model).where(model.tenant_id == tenant, model.id == identifier)
    row = db.scalar(statement.with_for_update() if lock else statement)
    if row is None:
        raise HTTPException(404, "Resource not found")
    return row


def view(row, *fields):
    return {"id": row.id, "created_at": row.created_at, "updated_at": row.updated_at,
            **{field: getattr(row, field) for field in fields}}


def ticket_view(row):
    return {
        **view(row, "conversation_id", "customer_user_id", "title", "description", "category",
               "priority", "status", "assignee_id", "satisfaction_rating", "satisfaction_comment"),
        "reference": ticket_reference(row.id),
    }


def message_view(row):
    return view(row, "role", "body", "sources", "attachment_name")


def conversation_view(row):
    return view(row, "customer_user_id", "customer_name", "customer_email", "channel", "subject", "mode", "unread", "outcome")


def call_view(row):
    return view(
        row, "customer_user_id", "customer_name", "customer_email", "customer_phone",
        "conversation_id", "ticket_id", "topic", "notes", "preferred_time",
        "scheduled_at", "meeting_url", "status", "assigned_agent_id", "resolution_notes",
    )


def notify(db, tenant, kind, title, resource, *, user_id=None, link=""):
    users = [user_id] if user_id else db.scalars(select(Member.user_id).where(Member.tenant_id == tenant))
    for recipient in users:
        db.add(Notification(
            tenant_id=tenant, user_id=recipient, audience="staff",
            kind=kind, title=title, resource_id=resource, link=link,
        ))


def notify_customer(db, tenant, customer_user_id, kind, title, resource, *, link=""):
    if not customer_user_id:
        return
    db.add(Notification(
        tenant_id=tenant, user_id=customer_user_id, audience="customer",
        kind=kind, title=title, resource_id=resource, link=link,
    ))


def audit(db, tenant, actor_id, action, target_type, target_id="", summary=""):
    db.add(AuditLog(
        tenant_id=tenant, actor_id=actor_id, action=action,
        target_type=target_type, target_id=target_id, summary=summary,
    ))


def activity(db, ticket, actor, kind, body):
    db.add(Activity(tenant_id=ticket.tenant_id, ticket_id=ticket.id, actor=actor, kind=kind, body=body))


def customer_ticket(db, tenant, conversation, identifier, *, lock=False):
    statement = select(Ticket).where(Ticket.tenant_id == tenant, Ticket.conversation_id == conversation,
                                    Ticket.id == identifier)
    return db.scalar(statement.with_for_update() if lock else statement)


def duplicate(db, conversation, category=None):
    statement = select(Ticket).where(Ticket.tenant_id == conversation.tenant_id,
        Ticket.conversation_id == conversation.id, Ticket.status.in_(ACTIVE))
    if category:
        statement = statement.where(Ticket.category == category)
    return db.scalar(statement.order_by(Ticket.created_at.desc()).limit(1))


def create_ticket(db, conversation, data, *, actor="customer"):
    existing = duplicate(db, conversation, data.category)
    if existing:
        return existing, True
    ticket = Ticket(
        tenant_id=conversation.tenant_id,
        conversation_id=conversation.id,
        customer_user_id=conversation.customer_user_id,
        **data.model_dump(),
    )
    db.add(ticket)
    db.flush()
    activity(db, ticket, actor, "created", "Customer confirmed ticket creation" if actor == "customer" else "Staff created the ticket")
    notify(db, ticket.tenant_id, "urgent_ticket" if ticket.priority == "urgent" else "new_ticket",
           "Urgent support ticket" if ticket.priority == "urgent" else "New support ticket", ticket.id)
    notify_customer(db, ticket.tenant_id, ticket.customer_user_id, "ticket_created",
                    f"Ticket {ticket_reference(ticket.id)} opened: {ticket.title[:90]}", ticket.id,
                    link=f"/customer/tickets/{ticket.id}")
    conversation.outcome = "ticket"
    return ticket, False


def escalate(db, conversation, ticket, reason, summary):
    existing = db.scalar(select(Escalation).where(Escalation.tenant_id == ticket.tenant_id,
                                                 Escalation.ticket_id == ticket.id))
    if existing:
        existing.reason, existing.summary, existing.resolved = reason, summary, False
    else:
        db.add(Escalation(tenant_id=ticket.tenant_id, ticket_id=ticket.id, reason=reason, summary=summary))
    ticket.status = Status.escalated
    conversation.mode, conversation.outcome = "human", "escalated"
    activity(db, ticket, "customer", "escalated", reason)
    notify_customer(db, ticket.tenant_id, ticket.customer_user_id, "escalation",
                    f"Human agent requested for {ticket_reference(ticket.id)}", ticket.id,
                    link=f"/customer/tickets/{ticket.id}")


def deliver_push(db, notification):
    if notification.audience == "customer":
        set_customer(db, notification.user_id)
        preference = db.scalar(select(CustomerPreference).where(CustomerPreference.user_id == notification.user_id))
        allowed = preference is None or preference.push_notifications
        devices = list(db.scalars(select(CustomerDevice).where(CustomerDevice.user_id == notification.user_id))) if allowed else []
        # Keep ticket and account details off the lock screen and out of the push payload.
        body = "You have a new support update."
        data = {"audience": "customer"}
    else:
        preference = db.scalar(select(Preference).where(Preference.tenant_id == notification.tenant_id,
                                                       Preference.user_id == notification.user_id))
        allowed = preference is None or preference.push
        devices = list(db.scalars(select(Device).where(Device.tenant_id == notification.tenant_id,
                                                       Device.user_id == notification.user_id))) if allowed else []
        body = notification.title
        data = {"kind": notification.kind, "id": notification.resource_id, "tenant_id": notification.tenant_id}
    if not devices:
        notification.push_status = "skipped"
        return
    notification.attempts += 1
    access = settings().expo_push_access_token
    headers = {"Authorization": f"Bearer {access}"} if access else {}
    accepted = 0
    rejected = 0
    retryable = False
    try:
        for start in range(0, len(devices), 100):
            batch = devices[start:start + 100]
            response = httpx.post("https://exp.host/--/api/v2/push/send", headers=headers, timeout=12, json=[
                {"to": device.token, "title": "Relaydesk", "body": body, "data": data}
                for device in batch
            ])
            response.raise_for_status()
            payload = response.json()
            results = payload.get("data") if isinstance(payload, dict) else None
            if not isinstance(results, list) or len(results) != len(batch):
                raise ValueError("Unexpected Expo Push response")
            for device, result in zip(batch, results, strict=True):
                if not isinstance(result, dict):
                    raise ValueError("Invalid Expo push ticket")
                if result.get("status") == "ok":
                    accepted += 1
                    continue
                rejected += 1
                details = result.get("details")
                error = details.get("error") if isinstance(details, dict) else None
                if error == "DeviceNotRegistered":
                    db.delete(device)
                elif error == "MessageRateExceeded":
                    retryable = True
    except httpx.HTTPStatusError as error:
        retryable |= error.response.status_code == 429 or error.response.status_code >= 500
        rejected += 1
        logger.warning("Push service request failed (%s)", notification.id)
    except (httpx.RequestError, ValueError):
        retryable = True
        rejected += 1
        logger.warning("Push service request failed (%s)", notification.id)

    # Retrying an already accepted batch would send duplicate notifications.
    if accepted:
        notification.push_status = "partial" if rejected else "submitted"
    elif not retryable or notification.attempts >= 3:
        notification.push_status = "failed"
