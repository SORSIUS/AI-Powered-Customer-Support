import hashlib
import io
import math
import re
import zipfile
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import pymupdf
from docx import Document as WordDocument
from fastapi import HTTPException, UploadFile
from openai import OpenAI
from sqlalchemy import or_, select

from .config import settings
from .models import Chunk, Document, VectorCleanup
from .storage import queue_blob_cleanup, read_blob, store_blob


MAX_FILE = 10 * 1024 * 1024
MAX_PAGES = 250
MAX_TEXT = 600_000
VECTOR_BATCH = 48


def resolve_vector_backend() -> str:
    config = settings()
    if config.vector_backend == "chroma":
        return "chroma"
    if config.vector_backend == "postgres":
        return "postgres"
    return "chroma" if config.chroma_url.strip() else "postgres"


def active_embedding_model() -> str:
    config = settings()
    if config.embedding_provider == "minilm":
        return "minilm-l6-v2"
    return config.embedding_model


def load_upload(file: UploadFile, *, attachment=False):
    name = re.split(r"[\\/]", file.filename or "")[-1]
    kind = name.rsplit(".", 1)[-1].lower()
    allowed = {"pdf", "docx", "txt"}
    if attachment:
        allowed.update({"png", "jpg", "jpeg"})
    if not name or len(name) > 180 or kind not in allowed or "." not in name:
        raise HTTPException(422, "Unsupported file type or filename")
    data = file.file.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise HTTPException(413, "File exceeds 10 MB")
    if not data:
        raise HTTPException(422, "File is empty")
    valid = {
        "pdf": lambda: data.startswith(b"%PDF-"),
        "docx": lambda: data.startswith(b"PK\x03\x04"),
        "png": lambda: data.startswith(b"\x89PNG\r\n\x1a\n"),
        "jpg": lambda: data.startswith(b"\xff\xd8\xff"),
        "jpeg": lambda: data.startswith(b"\xff\xd8\xff"),
        "txt": lambda: b"\0" not in data and bool(data.decode("utf-8-sig").strip()),
    }
    try:
        if valid[kind]():
            return name, kind, data
    except UnicodeError:
        pass
    raise HTTPException(422, "File content does not match its extension")


def extract(kind, data):
    if kind == "pdf":
        with pymupdf.open(stream=data, filetype="pdf") as pdf:
            if pdf.needs_pass or pdf.page_count > MAX_PAGES:
                raise ValueError("PDF is protected or exceeds the page limit")
            return [(page.number + 1, page.get_text(sort=True)) for page in pdf]
    if kind == "docx":
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            members = archive.infolist()
            if len(members) > 3000 or sum(item.file_size for item in members) > 32 * 1024 * 1024:
                raise ValueError("DOCX expanded size exceeds the limit")
        word = WordDocument(io.BytesIO(data))
        paragraphs = [item.text for item in word.paragraphs]
        for table in word.tables:
            paragraphs.extend(" | ".join(cell.text for cell in row.cells) for row in table.rows)
        return [(None, "\n".join(paragraphs))]
    return [(None, data.decode("utf-8-sig"))]


def split_text(raw, size, overlap):
    clean = re.sub(r"\s+", " ", raw).strip()
    start = 0
    while start < len(clean):
        end = min(start + size, len(clean))
        if end < len(clean):
            boundary = clean.rfind(" ", start + max(size // 2, overlap + 1), end)
            if boundary > start:
                end = boundary
        yield clean[start:end].strip()
        if end == len(clean):
            break
        start = end - overlap


@lru_cache
def vector_client():
    from chromadb import HttpClient

    url = urlsplit(settings().chroma_url)
    return HttpClient(host=url.hostname, port=url.port or (443 if url.scheme == "https" else 80),
                      ssl=url.scheme == "https")


def collection(tenant):
    return vector_client().get_or_create_collection(
        f"relay-{tenant}", embedding_function=None,
        configuration={"hnsw": {"space": "cosine"}},
    )


@lru_cache
def embedding_client():
    config = settings()
    if not config.embedding_api_key:
        raise RuntimeError("Embedding credentials are not configured")
    return OpenAI(base_url=config.embedding_base_url, api_key=config.embedding_api_key,
                  timeout=17, max_retries=1)


@lru_cache
def local_embedding_model():
    try:
        from chromadb.utils.embedding_functions.onnx_mini_lm_l6_v2 import ONNXMiniLM_L6_V2
    except ImportError as error:
        raise RuntimeError("Local MiniLM embeddings require onnxruntime or set EMBEDDING_PROVIDER=openai") from error

    model = ONNXMiniLM_L6_V2()
    model.DOWNLOAD_PATH = Path(settings().embedding_cache_dir)
    model.DOWNLOAD_PATH.mkdir(parents=True, exist_ok=True)
    return model


def embed(texts):
    if settings().embedding_provider == "minilm":
        return [vector.tolist() for vector in local_embedding_model()(texts)]
    result = embedding_client().embeddings.create(model=settings().embedding_model, input=texts)
    return [entry.embedding for entry in sorted(result.data, key=lambda entry: entry.index)]


def _cosine(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return -1.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return -1.0
    return dot / (na * nb)


def stage_document(db, tenant, name, kind, data, existing=None):
    stored = store_blob(tenant, "documents", kind, data)
    if existing is None:
        existing = Document(
            tenant_id=tenant,
            name=name,
            kind=kind,
            data=stored["data"],
            storage_provider=stored["storage_provider"],
            storage_key=stored["storage_key"],
            mime_type=stored["mime_type"],
            file_size=stored["file_size"],
            checksum=stored["checksum"],
        )
        db.add(existing)
    else:
        prior = existing.revision
        old_provider, old_key = existing.storage_provider, existing.storage_key
        existing.name, existing.kind, existing.data = name, kind, stored["data"]
        existing.storage_provider = stored["storage_provider"]
        existing.storage_key = stored["storage_key"]
        existing.mime_type = stored["mime_type"]
        existing.file_size = stored["file_size"]
        existing.checksum = stored["checksum"]
        existing.revision += 1
        existing.status, existing.error = "pending", ""
        if prior != existing.indexed_revision:
            db.add(VectorCleanup(tenant_id=tenant, document_id=existing.id, revision=prior))
        if old_key != stored["storage_key"]:
            queue_blob_cleanup(db, tenant, old_provider, old_key)
    db.flush()
    return existing


def document_bytes(document: Document) -> bytes:
    return read_blob(document.storage_provider, document.storage_key, document.data)


def ingest(db, document):
    config = settings()
    raw = document_bytes(document)
    pages = extract(document.kind, raw)
    if sum(len(text) for _, text in pages) > MAX_TEXT:
        raise ValueError("Extracted text exceeds the limit")
    pieces = [(page, part) for page, text in pages
              for part in split_text(text, config.chunk_size, config.chunk_overlap)]
    if not pieces:
        raise ValueError("No searchable text found. Scan-only PDFs require OCR first.")
    backend = resolve_vector_backend()
    model_name = active_embedding_model()
    vectors = collection(document.tenant_id) if backend == "chroma" else None
    revision = document.revision
    dim = None
    for start in range(0, len(pieces), VECTOR_BATCH):
        rows = []
        for position, (page, content) in enumerate(pieces[start:start + VECTOR_BATCH], start):
            identifier = hashlib.sha256(f"{document.id}:{revision}:{position}".encode()).hexdigest()[:32]
            rows.append(Chunk(
                id=identifier,
                tenant_id=document.tenant_id,
                document_id=document.id,
                revision=revision,
                page=page,
                content=content,
                embedding_model=model_name,
            ))
        values = embed([row.content for row in rows])
        if values:
            dim = len(values[0])
        if backend == "chroma":
            vectors.upsert(ids=[row.id for row in rows], embeddings=values, metadatas=[
                {"document_id": document.id, "revision": revision, "tenant_id": document.tenant_id} for _ in rows
            ])
        else:
            for row, vec in zip(rows, values, strict=True):
                row.embedding = vec
        db.add_all(rows)
    if document.indexed_revision is not None and document.indexed_revision != revision:
        db.add(VectorCleanup(tenant_id=document.tenant_id, document_id=document.id,
                             revision=document.indexed_revision))
    document.indexed_revision, document.status, document.error = revision, "completed", ""
    document.embedding_model = model_name
    document.embedding_dim = dim


def clean_vectors(db, job):
    if resolve_vector_backend() == "chroma":
        where = {"document_id": job.document_id}
        if job.revision is not None:
            where = {"$and": [where, {"revision": job.revision}]}
        collection(job.tenant_id).delete(where=where)
    if job.revision is not None:
        for row in db.scalars(select(Chunk).where(Chunk.tenant_id == job.tenant_id,
                                                   Chunk.document_id == job.document_id,
                                                   Chunk.revision == job.revision)):
            db.delete(row)
    db.delete(job)


SEARCH_TERMS = re.compile(r"\w+(?:-\w+)*")
SEARCH_STOP_WORDS = set("about and are can could does from have how into please should that the their this what when where which will with would you your".split())


def keyword_hits(db, statement, query, limit):
    terms = set(SEARCH_TERMS.findall(query.casefold())) - SEARCH_STOP_WORDS
    terms = sorted((term for term in terms if len(term) >= 3), key=lambda term: (-len(term), term))[:8]
    if not terms:
        return []
    rows = db.execute(statement.where(or_(*(Chunk.content.icontains(term, autoescape=True) for term in terms))))
    scored = []
    for chunk, name in rows:
        matches = set(terms).intersection(SEARCH_TERMS.findall(chunk.content.casefold()))
        if len(matches) >= 2 or (len(terms) == 1 and len(terms[0]) >= 5 and matches):
            scored.append((len(matches), chunk, name))
    scored.sort(key=lambda row: (-row[0], row[1].id))
    return [{"id": chunk.id, "document": name, "page": chunk.page, "text": chunk.content,
             "score": round(count / len(terms), 3)} for count, chunk, name in scored[:limit]]


def retrieve(db, tenant, query):
    config = settings()
    ready = db.scalar(select(Document.id).where(Document.tenant_id == tenant,
                                                  Document.status == "completed").limit(1))
    if not ready:
        return []
    chunks = select(Chunk, Document.name).join(
        Document, (Document.id == Chunk.document_id) & (Document.tenant_id == Chunk.tenant_id),
    ).where(Chunk.tenant_id == tenant, Chunk.revision == Document.indexed_revision,
            Document.status == "completed")
    query_vec = embed([query])[0]
    backend = resolve_vector_backend()
    if backend == "chroma":
        matches = collection(tenant).query(
            query_embeddings=[query_vec], n_results=config.retrieval_count * 4,
            include=["distances"],
        )
        if not matches["ids"] or not matches["distances"]:
            return keyword_hits(db, chunks, query, config.retrieval_count)
        scores = {key: 1 - distance for key, distance in zip(matches["ids"][0], matches["distances"][0])
                  if 1 - distance >= config.similarity_threshold}
        if not scores:
            return keyword_hits(db, chunks, query, config.retrieval_count)
        rows = db.execute(chunks.where(Chunk.id.in_(scores)))
        ordered = sorted(rows, key=lambda row: scores[row[0].id], reverse=True)
        return [{"id": chunk.id, "document": name, "page": chunk.page,
                 "text": chunk.content, "score": round(scores[chunk.id], 3)}
                for chunk, name in ordered[:config.retrieval_count]] or keyword_hits(db, chunks, query, config.retrieval_count)

    rows = db.execute(chunks.where(Chunk.embedding.is_not(None)))
    scored = []
    for chunk, name in rows:
        score = _cosine(query_vec, chunk.embedding)
        if score >= config.similarity_threshold:
            scored.append((score, chunk, name))
    scored.sort(key=lambda item: item[0], reverse=True)
    return [{"id": chunk.id, "document": name, "page": chunk.page,
             "text": chunk.content, "score": round(score, 3)}
            for score, chunk, name in scored[:config.retrieval_count]] or keyword_hits(db, chunks, query, config.retrieval_count)
