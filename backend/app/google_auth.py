import base64
import hashlib
import logging
import secrets
from datetime import timedelta
from typing import Annotated, Literal
from urllib.parse import urlencode

import httpx
import jwt
from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, EmailStr, Field, TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .config import settings
from .db import transaction
from .models import User
from .security import attach_auth_cookies, consume_credential, issue_credential, limit, session_tokens, validate_safe_next

router = APIRouter(prefix="/auth/google", tags=["Authentication"])
logger = logging.getLogger(__name__)
google_keys = jwt.PyJWKClient("https://www.googleapis.com/oauth2/v3/certs", timeout=10)
email_type = TypeAdapter(EmailStr)
Opaque = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43,86}$")]
MOBILE_REDIRECT = "relaydesk://oauth/google"


class Start(BaseModel):
    platform: Literal["web", "mobile"]
    challenge: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$")]
    intent: Literal["customer", "create_business", "join_business"] = "customer"
    next: str | None = Field(None, max_length=300)


class Exchange(BaseModel):
    code: Opaque
    verifier: Opaque


def s256(verifier):
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")


@router.get("")
def availability():
    config = settings()
    return {"enabled": bool(config.google_client_id), "redirect_uri": config.google_redirect_uri or None}


def configuration():
    config = settings()
    if not config.google_client_id:
        raise HTTPException(503, "Google sign-in is unavailable")
    return config


@router.post("/start")
def start(data: Start, request: Request):
    config = configuration()
    limit(request, "google-start", 12)
    upstream_verifier = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    safe_next = validate_safe_next(data.next)
    with transaction() as db:
        state = issue_credential(db, "google_state", timedelta(minutes=10), payload={
            "platform": data.platform,
            "challenge": data.challenge,
            "intent": data.intent,
            "next": safe_next,
            "nonce": nonce,
            "upstream_verifier": upstream_verifier,
        })
    query = urlencode({
        "client_id": config.google_client_id, "redirect_uri": config.google_redirect_uri,
        "response_type": "code", "scope": "openid email profile", "state": state, "nonce": nonce,
        "code_challenge": s256(upstream_verifier), "code_challenge_method": "S256",
    })
    return {"url": f"https://accounts.google.com/o/oauth2/v2/auth?{query}"}


def google_profile(config, code, flow):
    response = httpx.post("https://oauth2.googleapis.com/token", timeout=12, data={
        "grant_type": "authorization_code", "code": code, "redirect_uri": config.google_redirect_uri,
        "client_id": config.google_client_id, "client_secret": config.google_client_secret,
        "code_verifier": flow["upstream_verifier"],
    })
    response.raise_for_status()
    payload = response.json()
    token = payload.get("id_token") if isinstance(payload, dict) else None
    if not isinstance(token, str):
        raise ValueError("Missing Google ID token")
    key = google_keys.get_signing_key_from_jwt(token).key
    claims = jwt.decode(token, key, algorithms=["RS256"], audience=config.google_client_id,
                        issuer=["https://accounts.google.com", "accounts.google.com"],
                        options={"require": ["exp", "iat", "sub", "nonce", "email", "email_verified"]})
    nonce = claims["nonce"]
    if (not isinstance(nonce, str) or not nonce.isascii() or not secrets.compare_digest(nonce, flow["nonce"])
            or claims["email_verified"] is not True or claims.get("azp", config.google_client_id) != config.google_client_id):
        raise ValueError("Invalid Google identity")
    subject = claims["sub"]
    if not 1 <= len(subject) <= 255:
        raise ValueError("Invalid Google subject")
    email = email_type.validate_python(claims["email"]).lower()
    name = claims.get("name")
    return {"subject": subject, "email": email,
            "name": (name.strip()[:120] if isinstance(name, str) else "") or email.split("@", 1)[0][:120]}


def redirect(config, platform, **values):
    mobile = platform == "mobile"
    target = MOBILE_REDIRECT if mobile else config.web_url.rstrip("/") + "/google/callback"
    return RedirectResponse(target + ("?" if mobile else "#") + urlencode(values), status_code=303)


@router.get("/callback", include_in_schema=False)
def callback(request: Request, state: Opaque, code: str = Query("", max_length=2048)):
    config = configuration()
    limit(request, "google-return", 30)
    with transaction() as db:
        flow = consume_credential(db, state, "google_state").payload
    if not code:
        return redirect(config, flow["platform"], error="cancelled")
    try:
        profile = google_profile(config, code, flow)
    except (httpx.HTTPError, jwt.PyJWTError, ValidationError, ValueError, OSError) as error:
        logger.warning("Google sign-in could not verify the response (%s)", type(error).__name__)
        return redirect(config, flow["platform"], error="provider")
    with transaction() as db:
        handoff = issue_credential(db, "google_login", timedelta(minutes=2), payload={
            **profile,
            "challenge": flow["challenge"],
            "intent": flow.get("intent", "customer"),
            "next": flow.get("next"),
        })
    return redirect(config, flow["platform"], code=handoff)


def complete_login(data, response: Response):
    with transaction() as db:
        profile = consume_credential(db, data.code, "google_login").payload
        if not secrets.compare_digest(s256(data.verifier), profile["challenge"]):
            raise HTTPException(401, "Google sign-in could not be verified. Start again.")
        user = db.scalar(select(User).where(User.google_subject == profile["subject"]))
        if not user:
            if db.scalar(select(User.id).where(User.email == profile["email"])):
                raise HTTPException(409, "This email already has a Relaydesk account. Sign in with your password.")
            default_mode = "business" if profile.get("intent") in ("create_business", "join_business") else "customer"
            user = User(
                email=profile["email"],
                name=profile["name"],
                password="",
                google_subject=profile["subject"],
                default_mode=default_mode,
                email_verified=True,
            )
            db.add(user)
            db.flush()
        tokens = session_tokens(db, user)
        attach_auth_cookies(response, tokens["refresh_token"])
        return {**tokens, "intent": profile.get("intent", "customer"), "next": profile.get("next")}


@router.post("/exchange")
def exchange(data: Exchange, request: Request, response: Response):
    configuration()
    limit(request, "google-exchange", 20)
    try:
        return complete_login(data, response)
    except IntegrityError:
        return complete_login(data, response)
