import logging
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from . import auth, customer, google_auth, live, public, workspace
from .config import settings
from .db import transaction
from .rag import MAX_FILE, resolve_vector_backend
from .storage import resolve_storage_backend

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)

app = FastAPI(
    title="Relaydesk",
    version="2.0.0",
    lifespan=live.lifespan,
    docs_url=None if settings().environment == "production" else "/docs",
    redoc_url=None if settings().environment == "production" else "/redoc",
    openapi_url=None if settings().environment == "production" else "/openapi.json",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[url.strip() for url in settings().cors_origins.split(",") if url.strip()],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    expose_headers=["Content-Disposition", "X-Request-Id"],
)


class RequestLimit:
    def __init__(self, application=None, app=None):
        self.application = application or app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.application(scope, receive, send)
        maximum = MAX_FILE + 128 * 1024
        received = 0

        async def bounded_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > maximum:
                raise HTTPException(413, "Request exceeds upload limit")
            return message

        return await self.application(scope, bounded_receive, send)


app.add_middleware(RequestLimit)


@app.middleware("http")
async def response_headers(request: Request, call_next):
    request_id = request.headers.get("x-request-id") or uuid.uuid4().hex[:16]
    response = await call_next(request)
    response.headers["X-Request-Id"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if not request.url.path.startswith("/api/v1/public/") and not request.url.path.startswith("/chat/"):
        response.headers["X-Frame-Options"] = "DENY"
    if settings().environment == "production":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/health")
def health():
    return {
        "status": "ok",
        "environment": settings().environment,
        "storage": resolve_storage_backend(),
        "vector": resolve_vector_backend(),
    }


@app.get("/ready")
def ready():
    try:
        with transaction() as db:
            db.execute(text("SELECT 1"))
    except Exception:
        raise HTTPException(503, "Database unavailable") from None
    return {
        "status": "ready",
        "storage": resolve_storage_backend(),
        "vector": resolve_vector_backend(),
    }


for router in (auth.router, google_auth.router, auth.workspaces, customer.router, workspace.router, public.router, live.router):
    app.include_router(router, prefix="/api/v1")
