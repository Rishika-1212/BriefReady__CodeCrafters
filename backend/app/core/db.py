"""Database access.

* `db`                 – asyncpg pool wrapper used for ALL queries/transactions (service-role connection).
* `get_supabase_admin` – supabase-py admin client (SUPABASE_SECRET_KEY) for Auth-admin lookups.
* `install_db_exception_handlers` – maps SQL-level business errors (raised by trigger/functions) to HTTP codes.
"""
from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime
from functools import lru_cache
from typing import Any, AsyncIterator

import asyncpg
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.core.config import get_settings

logger = logging.getLogger(__name__)


async def _init_connection(conn: asyncpg.Connection) -> None:
    for typ in ("json", "jsonb"):
        await conn.set_type_codec(
            typ, schema="pg_catalog", encoder=lambda v: json.dumps(v, default=str), decoder=json.loads
        )


class Database:
    def __init__(self) -> None:
        self._pool: asyncpg.Pool | None = None

    @property
    def pool(self) -> asyncpg.Pool:
        if self._pool is None:
            raise RuntimeError("Database pool is not initialised; call `await db.connect()` first")
        return self._pool

    async def connect(self, dsn: str | None = None) -> None:
        if self._pool is not None:
            return
        s = get_settings()
        self._pool = await asyncpg.create_pool(
            dsn or s.database_url,
            min_size=s.db_pool_min,
            max_size=s.db_pool_max,
            init=_init_connection,
            statement_cache_size=0,  # required behind Supabase's pgbouncer (transaction pooling)
            command_timeout=30,
        )

    async def disconnect(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None

    async def fetch(self, sql: str, *args: Any) -> list[asyncpg.Record]:
        return await self.pool.fetch(sql, *args)

    async def fetchrow(self, sql: str, *args: Any) -> asyncpg.Record | None:
        return await self.pool.fetchrow(sql, *args)

    async def fetchval(self, sql: str, *args: Any) -> Any:
        return await self.pool.fetchval(sql, *args)

    async def execute(self, sql: str, *args: Any) -> str:
        return await self.pool.execute(sql, *args)

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[asyncpg.Connection]:
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                yield conn

    async def ping(self) -> bool:
        return (await self.fetchval("select 1")) == 1


db = Database()


async def enqueue_job(
    conn: Any,
    job_type: str,
    payload: dict[str, Any],
    *,
    run_at: datetime | None = None,
    dedupe_key: str | None = None,
) -> int | None:
    """Insert a job (optionally de-duplicated against other *pending* jobs). Works with db or a connection."""
    return await conn.fetchval(
        """
        insert into jobs (type, payload, run_at, dedupe_key)
        values ($1, $2::jsonb, coalesce($3, now()), $4)
        on conflict (dedupe_key) where status = 'pending' and dedupe_key is not null do nothing
        returning id
        """,
        job_type, payload, run_at, dedupe_key,
    )


# ----------------------------------------------------------------------------------------
# Supabase admin client (Auth admin API) – used only for display-name lookups.
# ----------------------------------------------------------------------------------------
@lru_cache
def get_supabase_admin():  # -> supabase.Client
    from supabase import create_client

    s = get_settings()
    return create_client(s.supabase_url, s.supabase_secret_key)


_display_cache: dict[str, str | None] = {}


async def lookup_user_display(user_id: Any) -> str | None:
    """Best-effort display name via Supabase Auth admin API (cached, never raises)."""
    import asyncio

    key = str(user_id)
    if key in _display_cache:
        return _display_cache[key]
    try:
        res = await asyncio.to_thread(get_supabase_admin().auth.admin.get_user_by_id, key)
        user = getattr(res, "user", None)
        meta = (getattr(user, "user_metadata", None) or {}) if user else {}
        name = meta.get("full_name") or meta.get("name") or (user.email.split("@")[0] if user and user.email else None)
    except Exception as exc:  # noqa: BLE001 - enrichment only
        logger.debug("display lookup failed for %s: %s", key, exc)
        name = None
    if len(_display_cache) > 2048:
        _display_cache.clear()
    _display_cache[key] = name
    return name


# ----------------------------------------------------------------------------------------
# SQL-raised business errors -> HTTP
# ----------------------------------------------------------------------------------------
SQL_ERROR_HTTP: dict[str, tuple[int, str]] = {
    "proposal_not_found": (404, "Proposal not found"),
    "not_ticket_owner": (403, "Only the ticket owner can do this"),
    "ticket_not_open": (409, "Ticket is not open (it may already have been assigned)"),
    "proposal_not_pending": (409, "Proposal has already been decided"),
    "illegal_ticket_transition": (400, "Illegal ticket state transition"),
}


def install_db_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(asyncpg.exceptions.RaiseError)
    async def _raise_error(_: Request, exc: asyncpg.exceptions.RaiseError) -> JSONResponse:
        msg = exc.message or ""
        code = msg.split(":", 1)[0].strip()
        if code in SQL_ERROR_HTTP:
            status_code, default = SQL_ERROR_HTTP[code]
            detail = msg if code == "illegal_ticket_transition" else default
            return JSONResponse(status_code=status_code, content={"detail": detail, "code": code})
        logger.exception("Unmapped SQL exception: %s", msg)
        return JSONResponse(status_code=500, content={"detail": "Internal server error"})

    @app.exception_handler(asyncpg.exceptions.UniqueViolationError)
    async def _unique(_: Request, exc: asyncpg.exceptions.UniqueViolationError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": "Resource already exists", "code": "conflict"})

    @app.exception_handler(asyncpg.exceptions.CheckViolationError)
    async def _check(_: Request, exc: asyncpg.exceptions.CheckViolationError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": "Value violates a database constraint", "code": "constraint"})
