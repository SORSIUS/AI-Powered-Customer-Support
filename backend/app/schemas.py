from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, EmailStr, Field, HttpUrl, StringConstraints


Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Body = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
Password = Annotated[str, StringConstraints(min_length=12, max_length=128)]
Code = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9-]{2,49}$")]


class Role(StrEnum):
    owner = "owner"
    admin = "admin"
    agent = "agent"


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
    progress = "in_progress"
    waiting = "waiting_for_customer"
    escalated = "escalated"
    resolved = "resolved"
    closed = "closed"


class Login(BaseModel):
    email: EmailStr
    password: Annotated[str, Field(min_length=1, max_length=128)]


class Register(Login):
    name: Short
    password: Password
    invitation: str | None = Field(None, max_length=120)


class TokenInput(BaseModel):
    token: str = Field(min_length=24, max_length=120)


class Recover(BaseModel):
    email: EmailStr


class Reset(TokenInput):
    password: Password


class Profile(BaseModel):
    name: Short


class Workspace(BaseModel):
    name: Short
    code: Code


class BusinessUpdate(BaseModel):
    name: Short
    description: str = Field("", max_length=900)
    logo_url: HttpUrl | Literal[""] = ""
    accent: str = Field("#087b72", pattern=r"^#[a-fA-F0-9]{6}$")


class Assistant(BaseModel):
    name: Short = "Relay Assistant"
    welcome: Body = "Hi! How can I help you today?"
    behavior: str = Field("", max_length=1400)
    fallback: Body = "I couldn't verify that in the knowledge base. I can help open a ticket or connect you with support."
    suggestions: list[Short] = Field(default_factory=list, max_length=4)


class Invite(BaseModel):
    email: EmailStr
    role: Literal["admin", "agent"]


class RoleUpdate(BaseModel):
    role: Literal["admin", "agent"]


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
    category: Category
    priority: Priority = Priority.medium


class Note(BaseModel):
    body: Body


class DeviceInput(BaseModel):
    token: str = Field(pattern=r"^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$", max_length=140)


class NotifyPreference(BaseModel):
    push: bool
