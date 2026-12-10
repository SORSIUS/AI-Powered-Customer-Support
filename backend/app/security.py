import hashlib
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from .config import settings
from .db import transaction
from .models import Business, Credential, Member, RateLimit, User, now


bearer = HTTPBearer(auto_error=False)
hasher = PasswordHasher()
dummy_hash = hasher.hash(secrets.token_urlsafe())
issuer = "relaydesk"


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


def session_tokens(db, user):
    return {
        "access_token": sign("staff", user.id, timedelta(minutes=15), version=password_version(user)),
        "refresh_token": issue_credential(db, "refresh", timedelta(days=30), user_id=user.id),
        "user": public_user(user),
    }


def public_user(user):
    return {"id": user.id, "name": user.name, "email": user.email}


def password_version(user):
    return hashlib.sha256(user.password.encode()).hexdigest()[:24]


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
        yield Scope(db, db.get(Business, workspace_id), user_id, member.role)


def business_by_code(db, code):
    business = db.scalar(select(Business).where(Business.code == code))
    if not business:
        raise HTTPException(404, "Business not found")
    return business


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
    db.execute(delete(RateLimit).where(RateLimit.window < int(time.time()) // 60 - 5))
