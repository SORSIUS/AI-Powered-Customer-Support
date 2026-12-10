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
    platform_role: Mapped[str] = mapped_column(String(20), default="user")
    phone: Mapped[str] = mapped_column(String(40), default="")
    avatar_url: Mapped[str] = mapped_column(Text, default="")
    bio: Mapped[str] = mapped_column(Text, default="")
    default_mode: Mapped[str] = mapped_column(String(16), default="customer")
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False)


class CustomerPreference(Record, Base):
    __tablename__ = "customer_preferences"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), unique=True)
    email_notifications: Mapped[bool] = mapped_column(Boolean, default=True)
    push_notifications: Mapped[bool] = mapped_column(Boolean, default=True)
    preferred_contact_method: Mapped[str] = mapped_column(String(20), default="chat")


class CustomerDevice(Base):
    __tablename__ = "customer_devices"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    token: Mapped[str] = mapped_column(String(140), primary_key=True)


class Business(Record, Base):
    __tablename__ = "businesses"
    code: Mapped[str] = mapped_column(String(60), unique=True)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    logo_url: Mapped[str] = mapped_column(Text, default="")
    accent: Mapped[str] = mapped_column(String(7), default="#087b72")
    category: Mapped[str] = mapped_column(String(64), default="General")
    email: Mapped[str] = mapped_column(String(320), default="")
    phone: Mapped[str] = mapped_column(String(40), default="")
    website_url: Mapped[str] = mapped_column(Text, default="")
    visibility: Mapped[str] = mapped_column(String(16), default="private", index=True)
    verified: Mapped[bool] = mapped_column(Boolean, default=False)
    support_hours: Mapped[str] = mapped_column(String(120), default="")
    channels: Mapped[dict] = mapped_column(JSON, default=lambda: {"chat": True, "tickets": True, "calls": True, "ai": True})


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


class BusinessInvitation(Tenant, Base):
    __tablename__ = "business_invitations"
    email: Mapped[str] = mapped_column(String(320), default="")
    role: Mapped[str] = mapped_column(String(12), default="agent")
    code_digest: Mapped[str] = mapped_column(String(64), unique=True)
    code_hint: Mapped[str] = mapped_column(String(24), default="")
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    accepted_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)


class AssistantConfig(Tenant, Base):
    __tablename__ = "assistant_configs"
    extra_constraints = (UniqueConstraint("tenant_id"),)
    values: Mapped[dict] = mapped_column(JSON)


class Document(Tenant, Base):
    __tablename__ = "documents"
    name: Mapped[str] = mapped_column(String(180))
    kind: Mapped[str] = mapped_column(String(8))
    data: Mapped[bytes] = mapped_column(LargeBinary, default=b"")
    status: Mapped[str] = mapped_column(String(12), default="pending")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    indexed_revision: Mapped[int | None] = mapped_column(Integer)
    error: Mapped[str] = mapped_column(Text, default="")
    storage_provider: Mapped[str] = mapped_column(String(16), default="database")
    storage_key: Mapped[str] = mapped_column(String(255), default="")
    mime_type: Mapped[str] = mapped_column(String(120), default="application/octet-stream")
    file_size: Mapped[int] = mapped_column(Integer, default=0)
    checksum: Mapped[str] = mapped_column(String(64), default="")
    embedding_model: Mapped[str] = mapped_column(String(120), default="")
    embedding_dim: Mapped[int | None] = mapped_column(Integer, nullable=True)


class Chunk(Tenant, Base):
    __tablename__ = "chunks"
    extra_constraints = (tenant_fk("document_id", "documents"),)
    document_id: Mapped[str] = mapped_column(String(32), index=True)
    revision: Mapped[int]
    page: Mapped[int | None]
    content: Mapped[str] = mapped_column(Text)
    embedding: Mapped[list | None] = mapped_column(JSON, nullable=True)
    embedding_model: Mapped[str] = mapped_column(String(120), default="")


class Conversation(Tenant, Base):
    __tablename__ = "conversations"
    customer_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    customer_name: Mapped[str] = mapped_column(String(120), default="Guest")
    customer_email: Mapped[str] = mapped_column(String(320), default="")
    channel: Mapped[str] = mapped_column(String(20), default="chat")
    subject: Mapped[str] = mapped_column(String(160), default="")
    mode: Mapped[str] = mapped_column(String(12), default="ai")
    unread: Mapped[bool] = mapped_column(Boolean, default=False)
    outcome: Mapped[str] = mapped_column(String(16), default="open")


class Message(Tenant, Base):
    __tablename__ = "messages"
    extra_constraints = (tenant_fk("conversation_id", "conversations"),)
    conversation_id: Mapped[str] = mapped_column(String(32), index=True)
    sender_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    role: Mapped[str] = mapped_column(String(12))
    body: Mapped[str] = mapped_column(Text)
    sources: Mapped[list] = mapped_column(JSON, default=list)
    attachment: Mapped[bytes | None] = mapped_column(LargeBinary)
    attachment_name: Mapped[str | None] = mapped_column(String(180))
    storage_provider: Mapped[str] = mapped_column(String(16), default="database")
    storage_key: Mapped[str] = mapped_column(String(255), default="")
    mime_type: Mapped[str] = mapped_column(String(120), default="application/octet-stream")
    file_size: Mapped[int] = mapped_column(Integer, default=0)
    checksum: Mapped[str] = mapped_column(String(64), default="")


class Ticket(Tenant, Base):
    __tablename__ = "tickets"
    extra_constraints = (tenant_fk("conversation_id", "conversations"), Index("ix_tickets_scope_status", "tenant_id", "status"))
    conversation_id: Mapped[str] = mapped_column(String(32), index=True)
    customer_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(160))
    description: Mapped[str] = mapped_column(Text)
    category: Mapped[str] = mapped_column(String(32))
    priority: Mapped[str] = mapped_column(String(12))
    status: Mapped[str] = mapped_column(String(24), default="open")
    assignee_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    satisfaction_rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    satisfaction_comment: Mapped[str] = mapped_column(Text, default="")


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


class CallRequest(Tenant, Base):
    __tablename__ = "call_requests"
    extra_constraints = (
        tenant_fk("conversation_id", "conversations", delete="SET NULL"),
        tenant_fk("ticket_id", "tickets", delete="SET NULL"),
    )
    customer_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    customer_name: Mapped[str] = mapped_column(String(120))
    customer_email: Mapped[str] = mapped_column(String(320), default="")
    customer_phone: Mapped[str] = mapped_column(String(40), default="")
    conversation_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    ticket_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    topic: Mapped[str] = mapped_column(String(160))
    notes: Mapped[str] = mapped_column(Text, default="")
    preferred_time: Mapped[str] = mapped_column(String(120), default="")
    scheduled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    meeting_url: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(20), default="requested", index=True)
    assigned_agent_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    resolution_notes: Mapped[str] = mapped_column(Text, default="")


class CustomerNote(Tenant, Base):
    __tablename__ = "customer_notes"
    customer_key: Mapped[str] = mapped_column(String(64), index=True)
    author_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    body: Mapped[str] = mapped_column(Text)


class AuditLog(Tenant, Base):
    __tablename__ = "audit_logs"
    actor_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    action: Mapped[str] = mapped_column(String(64))
    target_type: Mapped[str] = mapped_column(String(40))
    target_id: Mapped[str] = mapped_column(String(64), default="")
    summary: Mapped[str] = mapped_column(Text, default="")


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
    audience: Mapped[str] = mapped_column(String(16), default="staff")
    kind: Mapped[str] = mapped_column(String(24))
    title: Mapped[str] = mapped_column(String(160))
    resource_id: Mapped[str] = mapped_column(String(32))
    link: Mapped[str] = mapped_column(String(255), default="")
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


class BlobCleanup(Tenant, Base):
    __tablename__ = "blob_cleanup"
    storage_key: Mapped[str] = mapped_column(String(255))
    retry_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


TENANT_TABLES = tuple(model.__tablename__ for model in (
    BusinessInvitation, AssistantConfig, Document, Chunk, Conversation, Message, Ticket, Activity,
    Escalation, CallRequest, CustomerNote, AuditLog, Execution, ToolCall, Notification, Device, Preference, VectorCleanup,
    BlobCleanup,
))
