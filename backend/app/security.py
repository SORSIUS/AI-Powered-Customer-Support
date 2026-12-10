import hashlib
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from .config import settings
from .db import set_tenant, transaction
from .models import Business, BusinessInvitation, Credential, Member, RateLimit, User, now


bearer = HTTPBearer(auto_error=False)
hasher = PasswordHasher()
dummy_hash = hasher.hash(secrets.token_urlsafe())
issuer = "relaydesk"
REFRESH_COOKIE = "relay_refresh"
CSRF_COOKIE = "relay_csrf"
RESERVED_CODES = {
    "your-business", "new", "create", "join", "invitations", "admin", "api",
    "login", "register", "public", "customer", "business", "businesses", "app",
    "auth", "health", "ready", "docs", "redoc", "openapi",
}


def password_matches(encoded, password):
    try:
        return hasher.verify(encoded, password)
    except VerificationError:
        return False


def sign(kind, subject, lifetime, **extra):
    return jwt.encode(
        {"iss": issuer, "sub": subject, "kind": kind, "iat": now(),
         "exp": now() + lifetime, **extra},
        settings().jwt_secret, algorithm="HS256",
    )


def claims(auth, kind):
    if not auth:
        raise HTTPException(401, "Authentication required")
    try:
        payload = jwt.decode(
            auth.credentials, settings().jwt_secret, algorithms=["HS256"], issuer=issuer,
            options={"require": ["exp", "sub", "iat", "kind"]},
        )
        if payload["kind"] != kind:
            raise ValueError
        return payload
    except (jwt.InvalidTokenError, ValueError):
        raise HTTPException(401, "Session is invalid or expired") from None


def digest(raw):
    return hashlib.sha256(raw.encode()).hexdigest()


def ticket_reference(ticket_id: str) -> str:
    return f"TKT-{ticket_id[-4:].upper()}"


def validate_safe_next(target: str | None) -> str | None:
    if not target:
        return None
    cleaned = target.strip()
    if not cleaned.startswith("/") or cleaned.startswith("//") or "\\" in cleaned:
        return None
    parsed = urlsplit(cleaned)
    if parsed.scheme or parsed.netloc:
        return None
    return cleaned


def issue_credential(db, kind, lifetime, *, user_id=None, payload=None):
    raw = secrets.token_urlsafe(40)
    db.add(Credential(digest=digest(raw), kind=kind, user_id=user_id,
                      payload=payload or {}, expires_at=now() + lifetime))
    return raw


def consume_credential(db, raw, kind):
    row = db.scalar(select(Credential).where(
        Credential.digest == digest(raw), Credential.kind == kind,
        Credential.expires_at > now(),
    ).with_for_update())
    if not row:
        raise HTTPException(401, "Link or session is invalid or expired")
    db.delete(row)
    return row


def consume_user_credential(db, raw, kind):
    user_id = db.scalar(select(Credential.user_id).where(
        Credential.digest == digest(raw), Credential.kind == kind, Credential.expires_at > now(),
    ))
    user = db.get(User, user_id, with_for_update=True) if user_id else None
    if not user:
        raise HTTPException(401, "Link or session is invalid or expired")
    consume_credential(db, raw, kind)
    return user


def resolve_invitation(db, raw_token: str, *, email: str | None = None, consume: bool = False):
    cleaned = raw_token.strip()
    token_hash = digest(cleaned)
    criteria = (
        BusinessInvitation.code_digest == token_hash,
        BusinessInvitation.revoked.is_(False),
        BusinessInvitation.expires_at > now(),
    )
    invite = None
    if db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT set_config('relay.invitation_digest', :digest, true)"), {"digest": token_hash})
        tenant = db.scalar(select(BusinessInvitation.tenant_id).where(*criteria))
        db.execute(text("SELECT set_config('relay.invitation_digest', '', true)"))
        if tenant:
            set_tenant(db, tenant)
            invite = db.scalar(select(BusinessInvitation).where(*criteria).with_for_update())
    else:
        invite = db.scalar(select(BusinessInvitation).where(*criteria).with_for_update())
    if invite:
        if invite.accepted_at is not None and invite.email:
            raise HTTPException(409, "This invitation has already been used")
        if invite.email and email and invite.email.lower() != email.lower():
            raise HTTPException(403, "Invitation belongs to a different email address")
        if consume:
            invite.accepted_at = now()
        return {"tenant": invite.tenant_id, "email": invite.email, "role": invite.role, "invite_record": invite}

    legacy = db.scalar(select(Credential).where(
        Credential.digest == token_hash,
        Credential.kind == "invite",
        Credential.expires_at > now(),
    ).with_for_update())
    if not legacy:
        raise HTTPException(401, "Invitation code or link is invalid or expired")
    if legacy.payload.get("email") and email and legacy.payload["email"].lower() != email.lower():
        raise HTTPException(403, "Invitation belongs to a different email address")
    if consume:
        db.delete(legacy)
    return {"tenant": legacy.payload["tenant"], "email": legacy.payload.get("email", ""), "role": legacy.payload["role"], "invite_record": None}


def public_user(user):
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "platform_role": user.platform_role,
        "phone": user.phone,
        "avatar_url": user.avatar_url,
        "bio": user.bio,
        "default_mode": user.default_mode,
        "email_verified": user.email_verified,
    }


def password_version(user):
    return hashlib.sha256(user.password.encode()).hexdigest()[:24]


def session_tokens(db, user):
    return {
        "access_token": sign("staff", user.id, timedelta(minutes=15), version=password_version(user)),
        "refresh_token": issue_credential(db, "refresh", timedelta(days=30), user_id=user.id),
        "user": public_user(user),
    }


def attach_auth_cookies(response: Response, refresh_token: str) -> None:
    config = settings()
    secure = config.environment == "production"
    samesite = config.cookie_samesite
    if samesite == "none":
        secure = True
    response.set_cookie(
        key=REFRESH_COOKIE,
        value=refresh_token,
        max_age=30 * 24 * 3600,
        httponly=True,
        secure=secure,
        samesite=samesite,
        path="/api/v1/auth",
    )
    response.set_cookie(
        key=CSRF_COOKIE,
        value=secrets.token_urlsafe(24),
        max_age=30 * 24 * 3600,
        httponly=False,
        secure=secure,
        samesite=samesite,
        path="/",
    )


def clear_auth_cookies(response: Response) -> None:
    response.delete_cookie(key=REFRESH_COOKIE, path="/api/v1/auth")
    response.delete_cookie(key=CSRF_COOKIE, path="/")


def verify_cookie_origin(request: Request) -> None:
    config = settings()
    origin = request.headers.get("origin")
    if origin:
        allowed = {u.strip().rstrip("/") for u in config.cors_origins.split(",") if u.strip()}
        allowed.add(config.web_url.rstrip("/"))
        if origin.rstrip("/") not in allowed:
            raise HTTPException(403, "Origin not permitted for cookie session")


def staff_id(auth: HTTPAuthorizationCredentials | None = Depends(bearer)):
    token = claims(auth, "staff")
    with transaction() as db:
        user = db.get(User, token["sub"])
        if not user or not secrets.compare_digest(token.get("version", ""), password_version(user)):
            raise HTTPException(401, "Session is invalid or expired")
    return token["sub"]


@dataclass
class Scope:
    db: Session
    business: Business
    user_id: str
    role: str

    def require(self, *roles):
        if self.role not in roles:
            raise HTTPException(403, "This action requires a workspace administrator")


def staff_scope(workspace_id: str, user_id: str = Depends(staff_id)):
    with transaction(workspace_id) as db:
        member = db.scalar(select(Member).where(Member.tenant_id == workspace_id, Member.user_id == user_id))
        if not member:
            raise HTTPException(404, "Workspace not found")
        business = db.get(Business, workspace_id)
        if not business or business.visibility == "suspended":
            raise HTTPException(404, "Workspace not found")
        yield Scope(db, business, user_id, member.role)


def business_by_code(db, code, *, require_public: bool = False):
    cleaned = code.strip().lower()
    business = db.scalar(select(Business).where(Business.code == cleaned))
    if not business:
        raise HTTPException(404, "Business not found")
    if business.visibility in ("draft", "suspended", "archived"):
        raise HTTPException(404, "Business not found")
    if require_public and business.visibility != "public":
        raise HTTPException(404, "Business not found")
    return business


def require_support_channel(business, channel: str):
    if business.channels and not business.channels.get(channel, True):
        raise HTTPException(403, f"Support {channel} are not enabled for this business")


def limit(request: Request, group: str, maximum: int, *, subject: str = ""):
    ip = request.client.host if request.client else "unknown"
    key = f"{group}:{digest(subject or ip)}"
    window = int(time.time()) // 60
    with transaction() as db:
        table = RateLimit.__table__
        insert = pg_insert if db.bind.dialect.name == "postgresql" else sqlite_insert
        count = db.scalar(insert(table).values(key=key, window=window, count=1)
                          .on_conflict_do_update(index_elements=[table.c.key, table.c.window],
                                                 set_={"count": table.c.count + 1})
                          .returning(table.c.count))
    if count > maximum:
        raise HTTPException(429, "Too many requests. Try again in a minute.", headers={"Retry-After": "60"})


def expire_records(db):
    db.execute(delete(Credential).where(Credential.expires_at < datetime.now(UTC)))
    db.execute(delete(BusinessInvitation).where(BusinessInvitation.expires_at < datetime.now(UTC)))
    db.execute(delete(RateLimit).where(RateLimit.window < int(time.time()) // 60 - 5))
