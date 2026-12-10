from functools import lru_cache
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    database_url: str = "postgresql+psycopg://relay:relay@localhost:5432/relay"
    environment: str = "development"
    jwt_secret: str = Field(min_length=32)
    cors_origins: str = "http://localhost:5173"
    web_url: str = "http://localhost:5173"
    chroma_url: str = "http://localhost:8001"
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

    @model_validator(mode="after")
    def validate_chunks(self):
        if self.chunk_overlap >= self.chunk_size:
            raise ValueError("CHUNK_OVERLAP must be less than CHUNK_SIZE")
        if self.environment == "production":
            if self.jwt_secret.startswith("change-") or not self.web_url.startswith("https://"):
                raise ValueError("Production requires a generated JWT secret and HTTPS web URL")
        return self


@lru_cache
def settings() -> Settings:
    return Settings()
