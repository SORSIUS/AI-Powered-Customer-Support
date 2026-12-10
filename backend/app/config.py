from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def normalize_database_url(url: str) -> str:
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    database_url: str = "postgresql+psycopg://relay:relay@localhost:5432/relay"
    environment: str = "development"
    jwt_secret: str = Field(min_length=32)
    cors_origins: str = "http://localhost:5173"
    web_url: str = "http://localhost:5173"
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = ""
    chroma_url: str = ""
    vector_backend: Literal["auto", "chroma", "postgres"] = "auto"
    storage_backend: Literal["auto", "database", "s3"] = "auto"
    s3_bucket: str = ""
    s3_endpoint_url: str = ""
    s3_region: str = "us-east-1"
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    s3_prefix: str = "relaydesk"
    embedded_worker: bool = False
    llm_base_url: str = "https://api.groq.com/openai/v1"
    llm_model: str = "openai/gpt-oss-20b"
    llm_api_key: str = ""
    embedding_provider: Literal["openai", "minilm"] = "openai"
    embedding_cache_dir: str = ".cache/relaydesk/minilm"
    embedding_base_url: str = "https://api.openai.com/v1"
    embedding_model: str = "text-embedding-3-small"
    embedding_api_key: str = ""
    chunk_size: int = Field(1000, ge=300, le=4000)
    chunk_overlap: int = Field(160, ge=0, le=800)
    retrieval_count: int = Field(5, ge=1, le=12)
    similarity_threshold: float = Field(0.46, ge=0, le=1)
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""
    expo_push_access_token: str = ""
    db_pool_size: int = Field(5, ge=1, le=50)
    db_max_overflow: int = Field(10, ge=0, le=50)

    @model_validator(mode="after")
    def validate_chunks(self):
        self.database_url = normalize_database_url(self.database_url.strip())
        if self.chunk_overlap >= self.chunk_size:
            raise ValueError("CHUNK_OVERLAP must be less than CHUNK_SIZE")
        if self.environment == "production":
            if self.jwt_secret.startswith("change-") or not self.web_url.startswith("https://"):
                raise ValueError("Production requires a generated JWT secret and HTTPS web URL")
            origins = [o.strip() for o in self.cors_origins.split(",") if o.strip()]
            if any(o == "*" for o in origins):
                raise ValueError("Production CORS_ORIGINS cannot contain wildcard '*'")
        if self.storage_backend == "s3" and not (self.s3_bucket and self.s3_access_key_id and self.s3_secret_access_key):
            raise ValueError("S3 storage requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY")
        if self.vector_backend == "chroma" and not self.chroma_url:
            raise ValueError("VECTOR_BACKEND=chroma requires CHROMA_URL")
        google = (self.google_client_id, self.google_client_secret, self.google_redirect_uri)
        if any(google) and not all(google):
            raise ValueError("Set all three GOOGLE OAuth variables or leave all three blank")
        if self.google_redirect_uri:
            redirect = urlsplit(self.google_redirect_uri)
            secure = redirect.scheme == "https" or (self.environment == "development"
                        and redirect.scheme == "http" and redirect.hostname in ("localhost", "127.0.0.1"))
            if not secure or not redirect.hostname or redirect.username or redirect.query or redirect.fragment:
                raise ValueError("GOOGLE_REDIRECT_URI must be an HTTPS callback or an HTTP loopback callback in development")
        return self


@lru_cache
def settings() -> Settings:
    return Settings()
