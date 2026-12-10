from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, ForeignKeyConstraint, Index, Integer, LargeBinary, String, Text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, declared_attr


def now():
    return datetime.now(UTC)


def uid():
    return uuid4().hex


class Base(DeclarativeBase):
    pass


class Record:
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class User(Record, Base):
    __tablename__ = "users"
    email: Mapped[str] = mapped_column(String(320), unique=True)
    name: Mapped[str] = mapped_column(String(120))
    password: Mapped[str] = mapped_column(Text)
    google_subject: Mapped[str | None] = mapped_column(String(255), index=True, unique=True)


class Business(Record, Base):
    __tablename__ = "businesses"
    code: Mapped[str] = mapped_column(String(60), unique=True)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    logo_url: Mapped[str] = mapped_column(Text, default="")
    accent: Mapped[str] = mapped_column(String(7), default="#087b72")


class Member(Record, Base):
    __tablename__ = "members"
    __table_args__ = (UniqueConstraint("tenant_id", "user_id"),)
    tenant_id: Mapped[str] = mapped_column(ForeignKey("businesses.id", ondelete="CASCADE"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(12))


class Credential(Record, Base):
    __tablename__ = "credentials"
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    kind: Mapped[str] = mapped_column(String(12))
    payload: Mapped[dict] = mapped_column(JSON, default=dict)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


def tenant_fk(column, target, *, delete="CASCADE"):
    return ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"], ondelete=delete)


class Tenant(Record):
    tenant_id: Mapped[str] = mapped_column(ForeignKey("businesses.id", ondelete="CASCADE"), index=True)

    @declared_attr.directive
    def __table_args__(cls):
        return (UniqueConstraint("tenant_id", "id"), *getattr(cls, "extra_constraints", ()))


class AssistantConfig(Tenant, Base):
    __tablename__ = "assistant_configs"
    extra_constraints = (UniqueConstraint("tenant_id"),)
    values: Mapped[dict] = mapped_column(JSON)


class Document(Tenant, Base):
    __tablename__ = "documents"
    name: Mapped[str] = mapped_column(String(180))
    kind: Mapped[str] = mapped_column(String(8))
    data: Mapped[bytes] = mapped_column(LargeBinary)
    status: Mapped[str] = mapped_column(String(12), default="pending")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    indexed_revision: Mapped[int | None] = mapped_column(Integer)
    error: Mapped[str] = mapped_column(Text, default="")


class Chunk(Tenant, Base):
    __tablename__ = "chunks"
    extra_constraints = (tenant_fk("document_id", "documents"),)
    document_id: Mapped[str] = mapped_column(String(32), index=True)
    revision: Mapped[int]
    page: Mapped[int | None]
    content: Mapped[str] = mapped_column(Text)


class Conversation(Tenant, Base):
    __tablename__ = "conversations"
    customer_name: Mapped[str] = mapped_column(String(120), default="Guest")
    customer_email: Mapped[str] = mapped_column(String(320), default="")
    mode: Mapped[str] = mapped_column(String(12), default="ai")
    unread: Mapped[bool] = mapped_column(Boolean, default=False)
    outcome: Mapped[str] = mapped_column(String(16), default="open")


class Message(Tenant, Base):
    __tablename__ = "messages"
    extra_constraints = (tenant_fk("conversation_id", "conversations"),)
    conversation_id: Mapped[str] = mapped_column(String(32), index=True)
    role: Mapped[str] = mapped_column(String(12))
    body: Mapped[str] = mapped_column(Text)
    sources: Mapped[list] = mapped_column(JSON, default=list)
    attachment: Mapped[bytes | None] = mapped_column(LargeBinary)
    attachment_name: Mapped[str | None] = mapped_column(String(180))


class Ticket(Tenant, Base):
    __tablename__ = "tickets"
    extra_constraints = (tenant_fk("conversation_id", "conversations"), Index("ix_tickets_scope_status", "tenant_id", "status"))
    conversation_id: Mapped[str] = mapped_column(String(32), index=True)
    title: Mapped[str] = mapped_column(String(160))
    description: Mapped[str] = mapped_column(Text)
    category: Mapped[str] = mapped_column(String(32))
    priority: Mapped[str] = mapped_column(String(12))
    status: Mapped[str] = mapped_column(String(24), default="open")
    assignee_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))


class Activity(Tenant, Base):
    __tablename__ = "activities"
    extra_constraints = (tenant_fk("ticket_id", "tickets"),)
    ticket_id: Mapped[str] = mapped_column(String(32), index=True)
    actor: Mapped[str] = mapped_column(String(32))
    kind: Mapped[str] = mapped_column(String(20))
    body: Mapped[str] = mapped_column(Text)


class Escalation(Tenant, Base):
    __tablename__ = "escalations"
    extra_constraints = (tenant_fk("ticket_id", "tickets"), UniqueConstraint("tenant_id", "ticket_id"))
    ticket_id: Mapped[str] = mapped_column(String(32))
    reason: Mapped[str] = mapped_column(Text)
    summary: Mapped[str] = mapped_column(Text)
    resolved: Mapped[bool] = mapped_column(Boolean, default=False)


class Execution(Tenant, Base):
    __tablename__ = "executions"
    extra_constraints = (tenant_fk("conversation_id", "conversations"),)
    conversation_id: Mapped[str] = mapped_column(String(32), index=True)
    route: Mapped[str] = mapped_column(String(20), default="pending")
    status: Mapped[str] = mapped_column(String(16), default="running")


class ToolCall(Tenant, Base):
    __tablename__ = "tool_calls"
    extra_constraints = (tenant_fk("execution_id", "executions"),)
    execution_id: Mapped[str] = mapped_column(String(32), index=True)
    name: Mapped[str] = mapped_column(String(40))
    outcome: Mapped[str] = mapped_column(String(24))


class Notification(Tenant, Base):
    __tablename__ = "notifications"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    kind: Mapped[str] = mapped_column(String(24))
    title: Mapped[str] = mapped_column(String(160))
    resource_id: Mapped[str] = mapped_column(String(32))
    read: Mapped[bool] = mapped_column(Boolean, default=False)
    push_status: Mapped[str] = mapped_column(String(12), default="pending")
    attempts: Mapped[int] = mapped_column(Integer, default=0)


class Device(Tenant, Base):
    __tablename__ = "devices"
    extra_constraints = (UniqueConstraint("tenant_id", "user_id", "token"),)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    token: Mapped[str] = mapped_column(String(140))


class Preference(Tenant, Base):
    __tablename__ = "preferences"
    extra_constraints = (UniqueConstraint("tenant_id", "user_id"),)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    push: Mapped[bool] = mapped_column(Boolean, default=True)


class RateLimit(Base):
    __tablename__ = "rate_limits"
    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    window: Mapped[int] = mapped_column(Integer, primary_key=True)
    count: Mapped[int] = mapped_column(Integer, default=1)


class VectorCleanup(Tenant, Base):
    __tablename__ = "vector_cleanup"
    document_id: Mapped[str] = mapped_column(String(32), index=True)
    revision: Mapped[int | None]


TENANT_TABLES = tuple(model.__tablename__ for model in (
    AssistantConfig, Document, Chunk, Conversation, Message, Ticket, Activity, Escalation, Execution,
    ToolCall, Notification, Device, Preference, VectorCleanup,
))
