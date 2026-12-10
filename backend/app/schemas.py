from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, EmailStr, Field, HttpUrl, StringConstraints, field_validator


Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Body = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
Password = Annotated[str, StringConstraints(min_length=12, max_length=128)]
Code = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9-]{2,49}$")]

BUSINESS_CATEGORIES = (
    "General",
    "E-commerce & Retail",
    "SaaS & Technology",
    "Financial Services",
    "Healthcare & Wellness",
    "Education",
    "Logistics & Delivery",
    "Hospitality & Travel",
    "Professional Services",
    "Other",
)


class Role(StrEnum):
    owner = "owner"
    admin = "admin"
    agent = "agent"


class Visibility(StrEnum):
    draft = "draft"
    public = "public"
    private = "private"
    suspended = "suspended"
    archived = "archived"


class Category(StrEnum):
    general = "General Inquiry"
    product = "Product Issue"
    payment = "Payment and Billing"
    shipping = "Shipping and Delivery"
    refund = "Return and Refund"
    technical = "Technical Support"
    complaint = "Complaint"
    other = "Other"


class Priority(StrEnum):
    low = "low"
    medium = "medium"
    high = "high"
    urgent = "urgent"


class Status(StrEnum):
    open = "open"
    assigned = "assigned"
    progress = "in_progress"
    waiting = "waiting_for_customer"
    awaiting_business = "awaiting_business"
    confirm_resolution = "confirm_resolution"
    confirm_closure = "confirm_closure"
    escalated = "escalated"
    resolved = "resolved"
    closed = "closed"
    reopened = "reopened"


class CallStatus(StrEnum):
    requested = "requested"
    accepted = "accepted"
    scheduled = "scheduled"
    in_progress = "in_progress"
    completed = "completed"
    declined = "declined"
    cancelled = "cancelled"
    missed = "missed"


class Login(BaseModel):
    email: EmailStr
    password: Annotated[str, Field(min_length=1, max_length=128)]


class Register(Login):
    name: Short
    password: Password
    invitation: str | None = Field(None, max_length=120)
    default_mode: Literal["customer", "business"] = "customer"


class TokenInput(BaseModel):
    token: str = Field(min_length=6, max_length=160)


class OptionalTokenInput(BaseModel):
    token: str | None = Field(None, max_length=160)


class Recover(BaseModel):
    email: EmailStr


class Reset(TokenInput):
    password: Password


class Profile(BaseModel):
    name: Short
    phone: str = Field("", max_length=40)
    avatar_url: HttpUrl | Literal[""] = ""
    bio: str = Field("", max_length=500)
    default_mode: Literal["customer", "business"] | None = None


class CustomerPreferenceInput(BaseModel):
    email_notifications: bool = True
    push_notifications: bool = True
    preferred_contact_method: Literal["chat", "ticket", "call", "email"] = "chat"


class BusinessChannels(BaseModel):
    chat: bool = True
    tickets: bool = True
    calls: bool = True
    ai: bool = True


class Workspace(BaseModel):
    name: Short
    code: str = Field(min_length=3, max_length=50)
    category: str = Field("General", max_length=64)
    description: str = Field("", max_length=900)
    email: EmailStr | Literal[""] = ""
    phone: str = Field("", max_length=40)
    website_url: HttpUrl | Literal[""] = ""
    logo_url: HttpUrl | Literal[""] = ""
    accent: str = Field("#087b72", pattern=r"^#[a-fA-F0-9]{6}$")
    visibility: Literal["draft", "public", "private"] = "private"
    support_hours: str = Field("", max_length=120)
    channels: BusinessChannels = Field(default_factory=BusinessChannels)

    @field_validator("code")
    @classmethod
    def normalize_code(cls, value: str) -> str:
        cleaned = value.strip().lower()
        import re
        if not re.match(r"^[a-z0-9][a-z0-9-]{2,49}$", cleaned):
            raise ValueError("Business code must be 3-50 lowercase letters, numbers, or hyphens and start with a letter or number")
        return cleaned


class BusinessUpdate(BaseModel):
    name: Short
    category: str = Field("General", max_length=64)
    description: str = Field("", max_length=900)
    email: EmailStr | Literal[""] = ""
    phone: str = Field("", max_length=40)
    website_url: HttpUrl | Literal[""] = ""
    logo_url: HttpUrl | Literal[""] = ""
    accent: str = Field("#087b72", pattern=r"^#[a-fA-F0-9]{6}$")
    visibility: Literal["draft", "public", "private", "archived"] = "private"
    support_hours: str = Field("", max_length=120)
    channels: BusinessChannels = Field(default_factory=BusinessChannels)


class Assistant(BaseModel):
    name: Short = "Relay Assistant"
    welcome: Body = "Hi! How can I help you today?"
    behavior: str = Field("", max_length=1400)
    fallback: Body = "I couldn't verify that in the knowledge base. I can help open a ticket or connect you with support."
    suggestions: list[Short] = Field(default_factory=list, max_length=4)


class Invite(BaseModel):
    email: EmailStr | Literal[""] = ""
    role: Literal["admin", "agent"] = "agent"
    expires_in_hours: int = Field(72, ge=1, le=336)


class RoleUpdate(BaseModel):
    role: Literal["admin", "agent"]


class OwnershipTransfer(BaseModel):
    member_id: str = Field(pattern=r"^[a-f0-9]{32}$")


class Guest(BaseModel):
    name: Short = "Guest"
    email: EmailStr | None = None


class Chat(BaseModel):
    body: Body
    action: Literal["message", "create_ticket", "request_human", "update_ticket"] = "message"
    ticket_id: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")


class Article(BaseModel):
    title: Short
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80000)]
    kind: Literal["faq", "article"] = "faq"


class TicketPatch(BaseModel):
    status: Status | None = None
    priority: Priority | None = None
    assignee_id: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")


class TicketDetails(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=160)]
    description: Body
    category: Category = Category.general
    priority: Priority = Priority.medium


class CustomerTicketCreate(TicketDetails):
    conversation_id: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")


class CustomerFeedback(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str = Field("", max_length=1000)


class CallCreate(BaseModel):
    topic: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=160)]
    notes: str = Field("", max_length=1500)
    preferred_time: str = Field("", max_length=120)
    customer_phone: str = Field("", max_length=40)
    conversation_id: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")
    ticket_id: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")


class CallPatch(BaseModel):
    status: CallStatus = CallStatus.requested
    scheduled_at: datetime | None = None
    meeting_url: HttpUrl | Literal[""] = ""
    assigned_agent_id: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")
    resolution_notes: str = Field("", max_length=1500)


class Note(BaseModel):
    body: Body


class DeviceInput(BaseModel):
    token: str = Field(pattern=r"^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$", max_length=140)


class NotifyPreference(BaseModel):
    push: bool
