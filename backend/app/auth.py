import logging
import smtplib
from datetime import timedelta
from email.message import EmailMessage
from urllib.parse import urlencode

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from .config import settings
from .db import set_tenant, transaction
from .models import AssistantConfig, Business, Credential, Member, User
from .schemas import Login, OptionalTokenInput, Profile, Recover, Register, Reset, TokenInput, Workspace
from .security import (
    REFRESH_COOKIE, RESERVED_CODES, attach_auth_cookies, clear_auth_cookies, consume_user_credential, digest,
    dummy_hash, hasher, issue_credential, limit, password_matches, public_user, resolve_invitation,
    session_tokens, staff_id, verify_cookie_origin,
)
from .support import audit

router = APIRouter(prefix="/auth", tags=["Authentication"])
workspaces = APIRouter(prefix="/workspaces", tags=["Workspaces"])
logger = logging.getLogger(__name__)


def link_for(path, token):
    return f"{settings().web_url.rstrip('/')}/{path}?{urlencode({'token': token})}"


def send_link(address, subject, url):
    config = settings()
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = config.smtp_from, address, subject
    message.set_content(f"Open this link to continue:\n\n{url}\n\nIgnore this email if you did not request it.")
    try:
        with smtplib.SMTP(config.smtp_host, config.smtp_port, timeout=10) as smtp:
            smtp.starttls()
            if config.smtp_user:
                smtp.login(config.smtp_user, config.smtp_password)
            smtp.send_message(message)
    except (OSError, smtplib.SMTPException):
        logger.warning("Account email delivery failed")


@router.post("/register", status_code=201)
def register(data: Register, request: Request, response: Response):
    limit(request, "register", 8)
    try:
        with transaction() as db:
            email = data.email.lower()
            invite = resolve_invitation(db, data.invitation, email=email, consume=True) if data.invitation else None
            mode = "business" if invite else data.default_mode
            user = User(name=data.name, email=email, password=hasher.hash(data.password), default_mode=mode)
            db.add(user)
            db.flush()
            if invite:
                set_tenant(db, invite["tenant"])
                db.add(Member(tenant_id=invite["tenant"], user_id=user.id, role=invite["role"]))
                if invite.get("invite_record") is not None:
                    invite["invite_record"].accepted_by = user.id
                audit(db, invite["tenant"], user.id, "member.joined", "member", user.id, f"{email} joined as {invite['role']}")
            tokens = session_tokens(db, user)
            attach_auth_cookies(response, tokens["refresh_token"])
            return tokens
    except IntegrityError:
        raise HTTPException(409, "Registration could not be completed with this email") from None


@router.post("/login")
def login(data: Login, request: Request, response: Response):
    limit(request, "login", 20)
    limit(request, "login-account", 10, subject=data.email.lower())
    with transaction() as db:
        user = db.scalar(select(User).where(User.email == data.email.lower()).with_for_update())
        valid = password_matches(user.password if user and user.password else dummy_hash, data.password)
        if not user or not valid:
            raise HTTPException(401, "Email or password is incorrect")
        tokens = session_tokens(db, user)
        attach_auth_cookies(response, tokens["refresh_token"])
        return tokens


@router.post("/refresh")
def refresh(request: Request, response: Response, data: OptionalTokenInput | None = Body(default=None)):
    limit(request, "refresh", 120)
    raw = data.token if data and data.token else None
    if not raw:
        verify_cookie_origin(request)
        raw = request.cookies.get(REFRESH_COOKIE)
    if not raw:
        raise HTTPException(401, "Session is invalid or expired")
    with transaction() as db:
        tokens = session_tokens(db, consume_user_credential(db, raw, "refresh"))
        attach_auth_cookies(response, tokens["refresh_token"])
        return tokens


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, data: OptionalTokenInput | None = Body(default=None)):
    raw = data.token if data and data.token else None
    if not raw:
        verify_cookie_origin(request)
        raw = request.cookies.get(REFRESH_COOKIE)
    if raw:
        with transaction() as db:
            db.execute(delete(Credential).where(Credential.digest == digest(raw), Credential.kind == "refresh"))
    clear_auth_cookies(response)


@router.post("/recover", status_code=202)
def recover(data: Recover, request: Request, tasks: BackgroundTasks):
    limit(request, "recover", 5)
    if settings().smtp_host and settings().smtp_from:
        with transaction() as db:
            user = db.scalar(select(User).where(User.email == data.email.lower()))
            if user and user.password:
                token = issue_credential(db, "reset", timedelta(minutes=30), user_id=user.id)
                tasks.add_task(send_link, user.email, "Reset your Relaydesk password", link_for("reset", token))
    return {"message": "If the account exists and email delivery is enabled, a reset link will arrive shortly."}


@router.post("/reset", status_code=204)
def reset(data: Reset, request: Request, response: Response):
    limit(request, "reset", 10)
    with transaction() as db:
        user = consume_user_credential(db, data.token, "reset")
        user.password = hasher.hash(data.password)
        db.execute(delete(Credential).where(Credential.user_id == user.id))
    clear_auth_cookies(response)


@router.get("/me")
def get_me(user_id: str = Depends(staff_id)):
    with transaction() as db:
        user = db.get(User, user_id)
        return public_user(user)


@router.patch("/me")
def profile(data: Profile, user_id: str = Depends(staff_id)):
    with transaction() as db:
        user = db.get(User, user_id)
        user.name = data.name
        user.phone = data.phone.strip()
        user.avatar_url = str(data.avatar_url) if data.avatar_url else ""
        user.bio = data.bio.strip()
        if data.default_mode:
            user.default_mode = data.default_mode
        return public_user(user)


@workspaces.get("")
def list_workspaces(user_id: str = Depends(staff_id)):
    with transaction(principal=user_id) as db:
        rows = db.execute(select(Business, Member.role).join(Member, Member.tenant_id == Business.id)
                          .where(Member.user_id == user_id).order_by(Business.name))
        return [{**workspace_info(business), "role": role} for business, role in rows]


@workspaces.get("/invitations/{token}")
def preview_invitation(token: str, request: Request):
    limit(request, "invite-preview", 20)
    with transaction() as db:
        info = resolve_invitation(db, token, consume=False)
        business = db.get(Business, info["tenant"])
        if not business:
            raise HTTPException(404, "Business not found")
        return {
            "business_name": business.name,
            "business_code": business.code,
            "business_category": business.category,
            "role": info["role"],
            "email_restricted": bool(info["email"]),
        }


@workspaces.post("", status_code=201)
def create_workspace(data: Workspace, request: Request, user_id: str = Depends(staff_id)):
    limit(request, "workspace", 5, subject=user_id)
    if data.code in RESERVED_CODES:
        raise HTTPException(422, "Choose your own unique business code instead of a reserved or placeholder identifier")
    try:
        with transaction() as db:
            payload = data.model_dump(mode="json")
            business = Business(**payload)
            db.add(business)
            db.flush()
            set_tenant(db, business.id)
            db.add(Member(tenant_id=business.id, user_id=user_id, role="owner"))
            db.add(AssistantConfig(tenant_id=business.id, values={
                "name": f"{business.name} Support",
                "welcome": f"Hi! Welcome to {business.name} support. How can we help you today?",
                "behavior": "",
                "fallback": "I couldn't verify that in the knowledge base. I can help open a ticket or connect you with support.",
                "suggestions": [],
            }))
            audit(db, business.id, user_id, "business.created", "business", business.id, f"Created workspace {business.code}")
            return {**workspace_info(business), "role": "owner"}
    except IntegrityError:
        raise HTTPException(409, "This business code is already in use") from None


@workspaces.post("/join", status_code=204)
def join(data: TokenInput, user_id: str = Depends(staff_id)):
    with transaction() as db:
        user = db.get(User, user_id, with_for_update=True)
        invitation = resolve_invitation(db, data.token, email=user.email, consume=True)
        set_tenant(db, invitation["tenant"])
        member = db.scalar(select(Member).where(Member.tenant_id == invitation["tenant"], Member.user_id == user_id))
        if not member:
            db.add(Member(tenant_id=invitation["tenant"], user_id=user_id, role=invitation["role"]))
            if invitation.get("invite_record") is not None:
                invitation["invite_record"].accepted_by = user_id
            audit(db, invitation["tenant"], user_id, "member.joined", "member", user_id, f"{user.email} joined as {invitation['role']}")


def workspace_info(business):
    return {
        "id": business.id,
        "code": business.code,
        "name": business.name,
        "description": business.description,
        "logo_url": business.logo_url,
        "accent": business.accent,
        "category": business.category,
        "email": business.email,
        "phone": business.phone,
        "website_url": business.website_url,
        "visibility": business.visibility,
        "verified": business.verified,
        "support_hours": business.support_hours,
        "channels": business.channels or {"chat": True, "tickets": True, "calls": True, "ai": True},
    }
