import logging
import smtplib
from datetime import timedelta
from email.message import EmailMessage
from urllib.parse import urlencode

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from .config import settings
from .db import set_tenant, transaction
from .models import Business, Credential, Member, User
from .schemas import Login, Profile, Recover, Register, Reset, TokenInput, Workspace
from .security import (
    consume_credential, consume_user_credential, digest, dummy_hash, hasher, issue_credential, limit, password_matches,
    public_user, session_tokens, staff_id,
)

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
def register(data: Register, request: Request):
    limit(request, "register", 8)
    try:
        with transaction() as db:
            email = data.email.lower()
            invite = consume_credential(db, data.invitation, "invite") if data.invitation else None
            if invite and invite.payload["email"] != email:
                raise HTTPException(403, "Invitation belongs to a different email address")
            user = User(name=data.name, email=email, password=hasher.hash(data.password))
            db.add(user)
            db.flush()
            if invite:
                set_tenant(db, invite.payload["tenant"])
                db.add(Member(tenant_id=invite.payload["tenant"], user_id=user.id, role=invite.payload["role"]))
            return session_tokens(db, user)
    except IntegrityError:
        raise HTTPException(409, "Registration could not be completed with this email") from None


@router.post("/login")
def login(data: Login, request: Request):
    limit(request, "login", 20)
    limit(request, "login-account", 10, subject=data.email.lower())
    with transaction() as db:
        user = db.scalar(select(User).where(User.email == data.email.lower()).with_for_update())
        valid = password_matches(user.password if user and user.password else dummy_hash, data.password)
        if not user or not valid:
            raise HTTPException(401, "Email or password is incorrect")
        return session_tokens(db, user)


@router.post("/refresh")
def refresh(data: TokenInput, request: Request):
    limit(request, "refresh", 120)
    with transaction() as db:
        return session_tokens(db, consume_user_credential(db, data.token, "refresh"))


@router.post("/logout", status_code=204)
def logout(data: TokenInput):
    with transaction() as db:
        db.execute(delete(Credential).where(Credential.digest == digest(data.token), Credential.kind == "refresh"))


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
def reset(data: Reset, request: Request):
    limit(request, "reset", 10)
    with transaction() as db:
        user = consume_user_credential(db, data.token, "reset")
        user.password = hasher.hash(data.password)
        db.execute(delete(Credential).where(Credential.user_id == user.id))


@router.patch("/me")
def profile(data: Profile, user_id: str = Depends(staff_id)):
    with transaction() as db:
        user = db.get(User, user_id)
        user.name = data.name
        return public_user(user)


@workspaces.get("")
def list_workspaces(user_id: str = Depends(staff_id)):
    with transaction(principal=user_id) as db:
        rows = db.execute(select(Business, Member.role).join(Member, Member.tenant_id == Business.id)
                          .where(Member.user_id == user_id).order_by(Business.name))
        return [{**workspace_info(business), "role": role} for business, role in rows]


@workspaces.post("", status_code=201)
def create_workspace(data: Workspace, request: Request, user_id: str = Depends(staff_id)):
    limit(request, "workspace", 5, subject=user_id)
    try:
        with transaction() as db:
            business = Business(**data.model_dump())
            db.add(business)
            db.flush()
            set_tenant(db, business.id)
            db.add(Member(tenant_id=business.id, user_id=user_id, role="owner"))
            return {**workspace_info(business), "role": "owner"}
    except IntegrityError:
        raise HTTPException(409, "This business code is already in use") from None


@workspaces.post("/join", status_code=204)
def join(data: TokenInput, user_id: str = Depends(staff_id)):
    with transaction() as db:
        invitation = consume_credential(db, data.token, "invite").payload
        user = db.get(User, user_id, with_for_update=True)
        if invitation["email"] != user.email:
            raise HTTPException(403, "Invitation belongs to a different email address")
        set_tenant(db, invitation["tenant"])
        member = db.scalar(select(Member).where(Member.tenant_id == invitation["tenant"], Member.user_id == user_id))
        if not member:
            db.add(Member(tenant_id=invitation["tenant"], user_id=user_id, role=invitation["role"]))


def workspace_info(business):
    return {key: getattr(business, key) for key in ("id", "code", "name", "description", "logo_url", "accent")}
