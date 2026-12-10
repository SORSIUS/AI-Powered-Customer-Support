import logging
import time
from datetime import timedelta

import httpx
from sqlalchemy import or_, select

from .db import transaction
from .models import BlobCleanup, Business, Document, Notification, VectorCleanup, now
from .rag import clean_vectors, ingest
from .security import expire_records
from .storage import delete_blob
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
        push = db.scalar(select(Notification).where(
            Notification.tenant_id == tenant,
            Notification.audience == "staff",
            Notification.push_status == "pending",
            or_(
                Notification.attempts == 0,
                (Notification.attempts == 1) & (Notification.updated_at <= current - timedelta(seconds=10)),
                (Notification.attempts == 2) & (Notification.updated_at <= current - timedelta(seconds=30)),
            ),
        ).order_by(Notification.created_at).limit(1).with_for_update(skip_locked=True))
        if not push:
            return False
        deliver_push(db, push)
        return True


def work_blob_cleanup(tenant):
    with transaction(tenant) as db:
        job = db.scalar(select(BlobCleanup).where(
            BlobCleanup.tenant_id == tenant, BlobCleanup.retry_at <= now(),
        ).order_by(BlobCleanup.retry_at).limit(1).with_for_update(skip_locked=True))
        if not job:
            return False
        try:
            delete_blob(job.storage_key)
        except httpx.HTTPError:
            job.retry_at = now() + timedelta(minutes=1)
            logger.warning("Object cleanup deferred for job %s", job.id)
        else:
            db.delete(job)
        return True


def run_cycle(cycles: int = 0) -> bool:
    busy = False
    with transaction() as db:
        tenants = list(db.scalars(select(Business.id)))
        if cycles % 100 == 0:
            expire_records(db)
    for tenant in tenants:
        busy = work_blob_cleanup(tenant) or busy
        busy = work_document(tenant) or busy
        with transaction(tenant) as db:
            cleanup = db.scalar(select(VectorCleanup).where(VectorCleanup.tenant_id == tenant)
                                .order_by(VectorCleanup.created_at).limit(1).with_for_update(skip_locked=True))
            if cleanup:
                clean_vectors(db, cleanup)
                busy = True
        busy = work_push(tenant) or busy
    return busy


def run(stop_event=None):
    logging.basicConfig(level=logging.INFO)
    cycles = 0
    while stop_event is None or not stop_event.is_set():
        busy = False
        try:
            busy = run_cycle(cycles)
        except Exception:
            logger.warning("Worker could not reach a backing service; retrying")
            if stop_event is not None:
                stop_event.wait(4)
            else:
                time.sleep(4)
        cycles += 1
        delay = 0.25 if busy else 2
        if stop_event is not None:
            stop_event.wait(delay)
        else:
            time.sleep(delay)


if __name__ == "__main__":
    run()
