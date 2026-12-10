from contextlib import contextmanager
from functools import lru_cache

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session

from .config import normalize_database_url, settings


@lru_cache
def engine():
    config = settings()
    url = normalize_database_url(config.database_url)
    kwargs: dict = {"pool_pre_ping": True}
    if url.startswith("postgresql"):
        kwargs.update(
            pool_size=config.db_pool_size,
            max_overflow=config.db_max_overflow,
            pool_recycle=300,
            connect_args={"connect_timeout": 10},
        )
    return create_engine(url, **kwargs)


@event.listens_for(Session, "after_begin")
def apply_tenant(session, transaction, connection):
    tenant = session.info.get("tenant")
    principal = session.info.get("principal")
    customer = session.info.get("customer")
    if connection.dialect.name == "postgresql":
        connection.execute(
            text(
                "SELECT set_config('relay.tenant', :tenant, true), "
                "set_config('relay.principal', :principal, true), "
                "set_config('relay.customer', :customer, true)"
            ),
            {"tenant": tenant or "", "principal": principal or "", "customer": customer or ""},
        )


def set_tenant(db, tenant):
    db.info["tenant"] = tenant
    if db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT set_config('relay.tenant', :tenant, true)"), {"tenant": tenant or ""})


def set_customer(db, customer):
    db.info["customer"] = customer
    if db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT set_config('relay.customer', :customer, true)"), {"customer": customer or ""})


@contextmanager
def transaction(tenant: str | None = None, *, principal: str | None = None, customer: str | None = None):
    with Session(engine(), info={"tenant": tenant, "principal": principal, "customer": customer}) as db, db.begin():
        yield db
