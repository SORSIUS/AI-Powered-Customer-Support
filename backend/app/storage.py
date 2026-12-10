import hashlib
import hmac
from datetime import UTC, datetime
from urllib.parse import quote, urlsplit
from uuid import uuid4

import httpx

from .config import settings
from .models import BlobCleanup

MIME_MAP = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "txt": "text/plain; charset=utf-8",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "faq": "text/plain; charset=utf-8",
    "article": "text/plain; charset=utf-8",
}


def resolve_storage_backend() -> str:
    config = settings()
    if config.storage_backend == "s3":
        return "s3"
    if config.storage_backend == "auto" and config.s3_bucket and config.s3_access_key_id and config.s3_secret_access_key:
        return "s3"
    return "database"


def content_checksum(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def mime_for_kind(kind: str) -> str:
    return MIME_MAP.get(kind.lower(), "application/octet-stream")


def build_storage_key(tenant_id: str, category: str, kind: str) -> str:
    prefix = settings().s3_prefix.strip("/") or "relaydesk"
    ext = kind.lower().strip(".") or "bin"
    return f"{prefix}/{tenant_id}/{category}/{uuid4().hex}.{ext}"


def _s3_sign_headers(method: str, key: str, payload: bytes = b"", content_type: str = "") -> tuple[str, dict[str, str]]:
    config = settings()
    now = datetime.now(UTC)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    region = config.s3_region or "us-east-1"
    service = "s3"

    if config.s3_endpoint_url:
        parsed = urlsplit(config.s3_endpoint_url.rstrip("/"))
        host = parsed.netloc
        base_path = parsed.path.rstrip("/")
        canonical_uri = f"{base_path}/{config.s3_bucket}/{quote(key, safe='/')}"
        url = f"{parsed.scheme}://{host}{canonical_uri}"
    else:
        host = f"{config.s3_bucket}.s3.{region}.amazonaws.com"
        canonical_uri = f"/{quote(key, safe='/')}"
        url = f"https://{host}{canonical_uri}"

    payload_hash = hashlib.sha256(payload).hexdigest()
    headers = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if content_type:
        headers["content-type"] = content_type

    signed_keys = sorted(headers)
    canonical_headers = "".join(f"{k}:{headers[k]}\n" for k in signed_keys)
    signed_headers = ";".join(signed_keys)
    canonical_request = f"{method}\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"
    string_to_sign = (
        f"AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n"
        f"{hashlib.sha256(canonical_request.encode()).hexdigest()}"
    )

    def sign(k: bytes, msg: str) -> bytes:
        return hmac.new(k, msg.encode(), hashlib.sha256).digest()

    k_date = sign(f"AWS4{config.s3_secret_access_key}".encode(), date_stamp)
    k_region = sign(k_date, region)
    k_service = sign(k_region, service)
    k_signing = sign(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode(), hashlib.sha256).hexdigest()

    headers["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={config.s3_access_key_id}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    headers.pop("host", None)
    return url, headers


def store_blob(tenant_id: str, category: str, kind: str, data: bytes) -> dict:
    provider = resolve_storage_backend()
    key = build_storage_key(tenant_id, category, kind)
    checksum = content_checksum(data)
    mime_type = mime_for_kind(kind)
    size = len(data)
    if provider == "s3":
        url, headers = _s3_sign_headers("PUT", key, data, mime_type)
        response = httpx.put(url, headers=headers, content=data, timeout=20)
        response.raise_for_status()
        inline = b""
    else:
        inline = data
    return {
        "storage_provider": provider,
        "storage_key": key,
        "mime_type": mime_type,
        "file_size": size,
        "checksum": checksum,
        "data": inline,
    }


def read_blob(provider: str, key: str, inline_data: bytes | None) -> bytes:
    if provider == "s3" and key:
        url, headers = _s3_sign_headers("GET", key)
        response = httpx.get(url, headers=headers, timeout=20)
        response.raise_for_status()
        return response.content
    return inline_data or b""


def queue_blob_cleanup(db, tenant_id: str, provider: str, key: str) -> None:
    if provider == "s3" and key:
        db.add(BlobCleanup(tenant_id=tenant_id, storage_key=key))


def delete_blob(key: str) -> None:
    url, headers = _s3_sign_headers("DELETE", key)
    response = httpx.delete(url, headers=headers, timeout=10)
    if response.status_code != 404:
        response.raise_for_status()
