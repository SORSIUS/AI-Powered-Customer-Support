import asyncio
import logging
from contextlib import asynccontextmanager, suppress
from threading import Event
from uuid import UUID

import psycopg
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select
from sqlalchemy.engine import make_url

from .config import normalize_database_url, settings
from .db import transaction
from .models import Conversation, Member
from .security import claims, staff_id
from .worker import run as run_worker

logger = logging.getLogger(__name__)
router = APIRouter()
subscribers: dict[str, set[asyncio.Event]] = {}


def publish(channel, resource):
    key = f"{channel}:{resource}"
    for changed in tuple(subscribers.get(key, ())):
        changed.set()


def listen(loop, stopped):
    url = make_url(normalize_database_url(settings().database_url))
    if url.get_backend_name() != "postgresql":
        return
    dsn = url.set(drivername="postgresql").render_as_string(hide_password=False)
    while not stopped.is_set():
        try:
            with psycopg.connect(dsn, autocommit=True, connect_timeout=5) as conn:
                conn.execute("LISTEN relay_change")
                conn.execute("LISTEN relay_chat")
                conn.execute("LISTEN relay_customer")
                while not stopped.is_set():
                    for notice in conn.notifies(timeout=1):
                        loop.call_soon_threadsafe(publish, notice.channel, notice.payload)
        except (psycopg.Error, OSError):
            logger.warning("Workspace event connection lost; clients will use periodic refresh")
            stopped.wait(3)


@asynccontextmanager
async def lifespan(_):
    stopped = Event()
    listener = asyncio.create_task(asyncio.to_thread(listen, asyncio.get_running_loop(), stopped))
    embedded = None
    if settings().embedded_worker:
        embedded = asyncio.create_task(asyncio.to_thread(run_worker, stopped))
    try:
        yield
    finally:
        stopped.set()
        await listener
        if embedded is not None:
            await embedded


def verify_staff(tenant, token):
    if UUID(tenant).hex != tenant:
        raise ValueError
    identity = staff_id(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token))
    with transaction(tenant) as db:
        if not db.scalar(select(Member.id).where(Member.tenant_id == tenant, Member.user_id == identity)):
            raise HTTPException(404, "Workspace not found")
    return f"relay_change:{tenant}"


def verify_guest(code, token):
    guest = claims(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token), "guest")
    if guest.get("code") != code:
        raise HTTPException(404, "Conversation not found")
    with transaction(guest["tenant"]) as db:
        if not db.scalar(select(Conversation.id).where(Conversation.tenant_id == guest["tenant"],
                      Conversation.id == guest["sub"], Conversation.mode != "preview")):
            raise HTTPException(404, "Conversation not found")
    return f"relay_chat:{guest['sub']}"


def verify_customer(_, token):
    identity = staff_id(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token))
    return f"relay_customer:{identity}"


async def stream(websocket, verify, scope):
    await websocket.accept()
    changed = asyncio.Event()
    pending = None
    waiting = None
    key = None
    try:
        token = await asyncio.wait_for(websocket.receive_text(), 5)
        if len(token) > 2048:
            raise ValueError
        key = await run_in_threadpool(verify, scope, token)
        subscribers.setdefault(key, set()).add(changed)
        await websocket.send_text("ready")
        pending = asyncio.create_task(websocket.receive_text())
        while True:
            waiting = asyncio.create_task(changed.wait())
            done, _ = await asyncio.wait((waiting, pending), timeout=20, return_when=asyncio.FIRST_COMPLETED)
            if pending in done:
                pending.result()
                await websocket.close(code=1008)
                return
            if waiting not in done:
                waiting.cancel()
            await run_in_threadpool(verify, scope, token)
            if changed.is_set():
                changed.clear()
                await websocket.send_text("changed")
            else:
                await websocket.send_text("heartbeat")
    except WebSocketDisconnect:
        pass
    except (ValueError, HTTPException, TimeoutError):
        with suppress(RuntimeError):
            await websocket.close(code=1008)
    finally:
        if pending:
            pending.cancel()
        if waiting:
            waiting.cancel()
        listeners = subscribers.get(key)
        if listeners:
            listeners.discard(changed)
            if not listeners:
                subscribers.pop(key, None)


@router.websocket("/live/{workspace_id}")
async def staff_live(websocket: WebSocket, workspace_id: str):
    await stream(websocket, verify_staff, workspace_id)


@router.websocket("/public/{code}/live")
async def guest_live(websocket: WebSocket, code: str):
    await stream(websocket, verify_guest, code)


@router.websocket("/customer/live")
async def customer_live(websocket: WebSocket):
    await stream(websocket, verify_customer, "customer")
