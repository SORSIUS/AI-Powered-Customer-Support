from contextlib import contextmanager
from functools import lru_cache

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session

from .config import settings


@lru_cache
def engine():
    return create_engine(settings().database_url, pool_pre_ping=True)


@event.listens_for(Session, "after_begin")
def apply_tenant(session, transaction, connection):
    tenant = session.info.get("tenant")
    principal = session.info.get("principal")
    if connection.dialect.name == "postgresql" and (tenant or principal):
        connection.execute(text("SELECT set_config('relay.tenant', :tenant, true), "
                                "set_config('relay.principal', :principal, true)"),
                           {"tenant": tenant or "", "principal": principal or ""})


def set_tenant(db, tenant):
    db.info["tenant"] = tenant
    if db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT set_config('relay.tenant', :tenant, true)"), {"tenant": tenant})


@contextmanager
def transaction(tenant: str | None = None, *, principal: str | None = None):
    with Session(engine(), info={"tenant": tenant, "principal": principal}) as db, db.begin():
        yield db
