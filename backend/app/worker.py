import logging
import time
from datetime import timedelta

from sqlalchemy import or_, select

from .db import transaction
from .models import Business, Document, Notification, VectorCleanup, now
from .rag import clean_vectors, ingest
from .security import expire_records
from .support import deliver_push


logger = logging.getLogger(__name__)


def work_document(tenant):
    with transaction(tenant) as db:
        row = db.scalar(select(Document).where(Document.tenant_id == tenant, or_(
            Document.status == "pending",
            (Document.status == "processing") & (Document.updated_at < now() - timedelta(minutes=15)),
        )).order_by(Document.updated_at).limit(1).with_for_update(skip_locked=True))
        if not row:
            return False
        row.status = "processing"
        row.updated_at = now()
        identifier, revision = row.id, row.revision
    try:
        with transaction(tenant) as db:
            row = db.get(Document, identifier, with_for_update=True)
            if row and row.revision == revision and row.status == "processing":
                ingest(db, row)
    except Exception as error:
        logger.warning("Document processing failed for %s (%s)", identifier, type(error).__name__)
        with transaction(tenant) as db:
            row = db.get(Document, identifier, with_for_update=True)
            if row and row.revision == revision and row.status == "processing":
                row.status = "failed"
                row.error = str(error) if type(error) is ValueError else "Processing failed. Check service settings and retry."
    return True


def work_push(tenant):
    current = now()
    with transaction(tenant) as db:
        push = db.scalar(select(Notification).where(Notification.tenant_id == tenant,
            Notification.push_status == "pending", or_(
                Notification.attempts == 0,
                (Notification.attempts == 1) & (Notification.updated_at <= current - timedelta(seconds=10)),
                (Notification.attempts == 2) & (Notification.updated_at <= current - timedelta(seconds=30)),
            )).order_by(Notification.created_at).limit(1).with_for_update(skip_locked=True))
        if not push:
            return False
        deliver_push(db, push)
        return True


def run():
    logging.basicConfig(level=logging.INFO)
    cycles = 0
    while True:
        busy = False
        try:
            with transaction() as db:
                tenants = list(db.scalars(select(Business.id)))
                if cycles % 100 == 0:
                    expire_records(db)
            for tenant in tenants:
                busy = work_document(tenant) or busy
                with transaction(tenant) as db:
                    cleanup = db.scalar(select(VectorCleanup).where(VectorCleanup.tenant_id == tenant)
                                        .order_by(VectorCleanup.created_at).limit(1).with_for_update(skip_locked=True))
                    if cleanup:
                        clean_vectors(db, cleanup)
                        busy = True
                busy = work_push(tenant) or busy
        except Exception:
            logger.warning("Worker could not reach a backing service; retrying")
            time.sleep(4)
        cycles += 1
        time.sleep(0.25 if busy else 2)


if __name__ == "__main__":
    run()
