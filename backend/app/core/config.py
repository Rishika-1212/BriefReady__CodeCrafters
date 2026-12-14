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

    # --- rate limiting (app/core/rate_limit.py) ---
    # Specs are comma-separated "<count>/<window>" rules (window units s|m|h|d), e.g. "5/10m,20/1h"; "off" disables one.
    rate_limit_enabled: bool = True
    rate_limit_backend: Literal["auto", "upstash", "memory"] = "auto"  # auto -> upstash when configured, else memory
    rate_limit_fail_open: bool = True  # if Redis is unreachable: True = allow + log, False = 503
    rate_limit_key_prefix: str = "br"
    upstash_redis_rest_url: str | None = Field(
        default=None, validation_alias=AliasChoices("UPSTASH_REDIS_REST_URL", "KV_REST_API_URL")
    )
    upstash_redis_rest_token: str | None = Field(
        default=None, validation_alias=AliasChoices("UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_TOKEN")
    )
    upstash_timeout_s: float = 2.0
    rate_limit_global_user: str = "120/1m"
    rate_limit_global_ip: str = "30/1m"
    rate_limit_ai_brief: str = "5/10m,20/1h"
    rate_limit_ai_proposal: str = "10/10m,40/1h"
    rate_limit_upload: str = "5/1m,30/1h"
    rate_limit_chat: str = "10/10s,60/1m"
    rate_limit_search: str = "10/1m,100/1h"
    rate_limit_matches: str = "20/1m,200/1h"
    rate_limit_ticket_create: str = "5/1m,30/1h"
    rate_limit_proposal_submit: str = "5/1m,30/1h"
    rate_limit_milestone: str = "20/1m,200/1h"
    rate_limit_review: str = "5/1m,20/1h"
    rate_limit_dispute: str = "3/10m,10/1d"
    rate_limit_plan: str = "20/1m,200/1h"            # plan edits / submit / respond / collaborators
    rate_limit_plan_ai: str = "5/10m,20/1h"          # AI-backed plan generation, assets, prompt improvement
    rate_limit_profile_write: str = "10/1m,60/1h"
    # duplicate-submission guard for business POSTs (app/core/idempotency.py)
    idempotency_key_ttl_s: int = 24 * 3600     # explicit `Idempotency-Key` header
    idempotency_duplicate_window_s: int = 10   # identical body without a key

    # --- uploads (Supabase Storage `deliverables`, via server-issued signed upload URLs) ---
    upload_bucket: str = "deliverables"
    upload_max_bytes: int = 25 * 1024 * 1024
    upload_project_quota_bytes: int = 1024 * 1024 * 1024
    # PDF, DOCX, TXT, PNG, JPG/JPEG, WEBP, ZIP. Keep in sync with migration 010 and frontend/src/features/chat/storage.ts.
    upload_allowed_mime_types: str = (
        "application/pdf,"
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document,"
        "text/plain,image/png,image/jpeg,image/webp,application/zip,application/x-zip-compressed"
    )
    upload_orphan_ttl_s: int = 24 * 3600
    upload_orphan_sweep_interval_s: float = 3600.0

    @property
    def upload_allowed_mime_set(self) -> frozenset[str]:
        return frozenset(m.strip().lower() for m in self.upload_allowed_mime_types.split(",") if m.strip())

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
