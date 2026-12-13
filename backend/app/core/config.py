"""Typed settings loaded from environment variables / `.env` (Pydantic Settings)."""
from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
        populate_by_name=True,
    )

    # --- app ---
    app_env: Literal["development", "staging", "production", "test"] = "development"
    log_level: str = "INFO"
    api_prefix: str = "/api/v1"
    cors_origins: str = "http://localhost:5173"
    cors_origin_regex: str = r"https://briefready(-[a-z0-9-]+)?\.vercel\.app"

    # --- supabase ---
    supabase_url: str
    supabase_publishable_key: str | None = Field(
        default=None,
        validation_alias=AliasChoices("SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY"),
    )
    supabase_secret_key: str = Field(
        validation_alias=AliasChoices("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"),
    )
    supabase_jwt_secret: str | None = None  # only for legacy HS256 projects; otherwise JWKS is used
    jwt_audience: str = "authenticated"
    database_url: str = Field(
        validation_alias=AliasChoices("DATABASE_URL", "SUPABASE_DB_URL"),
    )
    db_pool_min: int = 1
    db_pool_max: int = 10

    # --- AI engine ---
    ai_engine_mode: Literal["auto", "package", "http", "gemini"] = "auto"
    ai_engine_url: str | None = None
    ai_engine_api_key: str | None = None
    ai_engine_timeout_s: float = 60.0
    gemini_api_key: str | None = None
    gemini_model: str = Field(
        default="gemini-3.5-flash-lite",
        validation_alias=AliasChoices("GEMINI_MODEL", "BRIEFREADY_GEMINI_MODEL", "BRIEFREADY_EXTRACTION_MODEL"),
    )
    gemini_embedding_model: str = Field(
        default="gemini-embedding-2",
        validation_alias=AliasChoices("GEMINI_EMBEDDING_MODEL", "BRIEFREADY_EMBEDDING_MODEL"),
    )
    embedding_dim: int = Field(
        default=768,
        validation_alias=AliasChoices("EMBEDDING_DIM", "BRIEFREADY_EMBEDDING_DIMENSIONS"),
    )
    brief_cache_ttl_s: int = 7 * 24 * 3600
    brief_memory_cache_size: int = 512

    # --- worker ---
    worker_poll_interval_s: float = 2.0
    worker_concurrency: int = 4
    worker_job_timeout_s: float = 120.0
    scope_check_min_interval_s: int = 30
    auto_accept_days: int = 7
    auto_accept_sweep_interval_s: float = 60.0

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
