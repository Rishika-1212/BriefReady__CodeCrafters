"""Brief analysis with SHA-256 result caching + persisted Brief CRUD."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import ValidationError

from app.core.ai_client import AIEngineError, get_ai_client
from app.core.config import get_settings
from app.core.db import db
from app.modules.brief.deliverables import clean_deliverables, is_milestone_deliverable
from app.core.types import normalize_skills
from app.modules.brief.schemas import BriefDocument, BriefOut

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------------- hashing
def _norm(text: str) -> str:
    return " ".join(text.split())


def compute_input_hash(
    kind: str, raw_request: str, client_reply: str | None = None, previous_brief: dict[str, Any] | None = None
) -> str:
    """SHA-256 over a canonical encoding of every input that influences the AI output."""
    payload = {"kind": kind, "raw": _norm(raw_request), "reply": _norm(client_reply) if client_reply else None, "prev": previous_brief}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------------- memory cache
class TTLCache:
    def __init__(self, max_size: int, ttl_s: float) -> None:
        self._d: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()
        self.max_size, self.ttl_s = max_size, ttl_s

    def get(self, key: str) -> dict[str, Any] | None:
        item = self._d.get(key)
        if item is None:
            return None
        ts, value = item
        if time.monotonic() - ts > self.ttl_s:
            self._d.pop(key, None)
            return None
        self._d.move_to_end(key)
        return value

    def put(self, key: str, value: dict[str, Any]) -> None:
        self._d[key] = (time.monotonic(), value)
        self._d.move_to_end(key)
        while len(self._d) > self.max_size:
            self._d.popitem(last=False)

    def clear(self) -> None:
        self._d.clear()


_memory: TTLCache | None = None
_inflight: dict[str, asyncio.Future[dict[str, Any]]] = {}


def _mem() -> TTLCache:
    global _memory
    if _memory is None:
        s = get_settings()
        _memory = TTLCache(s.brief_memory_cache_size, min(s.brief_cache_ttl_s, 6 * 3600))
    return _memory


def reset_caches() -> None:
    _mem().clear()
    _inflight.clear()


async def get_or_compute(key: str, kind: str, compute: Callable[[], Awaitable[dict[str, Any]]]) -> tuple[dict[str, Any], bool]:
    """Returns (result, cached). Memory -> DB -> coalesce concurrent identical requests -> compute."""
    hit = _mem().get(key)
    if hit is not None:
        return hit, True

    try:
        row = await db.fetchrow(
            "select result from brief_cache where input_hash = $1 and created_at > now() - make_interval(secs => $2)",
            key, float(get_settings().brief_cache_ttl_s),
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("brief_cache read failed: %s", exc)
        row = None
    if row is not None:
        _mem().put(key, row["result"])
        return row["result"], True

    pending = _inflight.get(key)
    if pending is not None:
        return await asyncio.shield(pending), True

    fut: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
    _inflight[key] = fut
    try:
        result = await compute()
        fut.set_result(result)
    except BaseException as exc:
        fut.set_exception(exc)
        fut.exception()
        raise
    finally:
        _inflight.pop(key, None)

    _mem().put(key, result)
    try:
        await db.execute(
            """insert into brief_cache (input_hash, kind, result) values ($1, $2, $3::jsonb)
               on conflict (input_hash) do update set result = excluded.result, created_at = now()""",
            key, kind, result,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("brief_cache write failed: %s", exc)
    return result, False


# ---------------------------------------------------------------------------------- normalisation
def normalize_brief(raw: Any) -> dict[str, Any]:
    """Validate the engine output and make it safe: unique item ids, bounded readiness_score."""
    if not isinstance(raw, dict):
        raise AIEngineError("AI engine returned a non-object brief")
    try:
        brief = BriefDocument.model_validate(raw)
    except ValidationError as exc:
        raise AIEngineError(f"AI engine returned an invalid brief: {exc.errors()[:3]}") from exc

    used: set[str] = set()
    for n, item in enumerate(brief.items, start=1):
        candidate = (item.id or f"i{n}").strip() or f"i{n}"
        while candidate in used:
            candidate = f"{candidate}_{n}"
        item.id = candidate
        used.add(candidate)

    if "readiness_score" not in raw:
        scored = [i for i in brief.items if i.status != "tbc"]
        brief.readiness_score = round(100 * len(scored) / len(brief.items)) if brief.items else 0
    try:
        brief.skills = normalize_skills(brief.skills)
    except ValueError:
        brief.skills = list(dict.fromkeys(" ".join(s.strip().lower().split())[:40] for s in brief.skills if s.strip()))

    item_dicts = [item.model_dump(mode="json") for item in brief.items]
    brief.deliverables = clean_deliverables(item_dicts, brief.deliverables)
    if not brief.deliverables and brief.items:
        brief.deliverables = [
            {
                "id": f"dl_{item.id}",
                "title": getattr(item, "title", None) or item.text,
                "done": False,
                "source_item_id": item.id,
                "is_change_request": item.status == "change_request",
            }
            for item in brief.items
            if item.status in ("confirmed", "change_request")
            and is_milestone_deliverable(item.model_dump(mode="json"))
        ]
    return brief.model_dump(mode="json")


def compute_tbc_stats(items: list[dict[str, Any]]) -> tuple[int, float]:
    total = len(items)
    if total == 0:
        return 0, 0.0
    tbc = sum(1 for i in items if str(i.get("status", "tbc")).lower() not in ("confirmed", "change_request"))
    return tbc, round(tbc / total, 3)


def _row_to_brief_out(row: Any, ticket_id: UUID | None = None) -> BriefOut:
    doc = dict(row["document"] or {})
    items = list(doc.get("items") or [])
    deliverables = clean_deliverables(items, list(doc.get("deliverables") or []))
    tbc_count, tbc_factor = compute_tbc_stats(items)
    return BriefOut(
        id=row["id"],
        owner_id=row["owner_id"],
        title=row["title"],
        original_text=row["original_text"],
        replies=list(row["replies"] or []),
        items=items,
        deliverables=deliverables,
        change_requests=list(doc.get("change_requests") or []),
        questions=list(doc.get("questions") or []),
        skills=list(doc.get("skills") or []),
        summary=str(doc.get("summary") or ""),
        budget_min=doc.get("budget_min"),
        budget_max=doc.get("budget_max"),
        deadline=doc.get("deadline"),
        readiness_score=row["readiness_score"],
        tbc_count=tbc_count,
        tbc_factor=tbc_factor,
        status=row["status"],
        ticket_id=ticket_id,
        vague_flags=list(doc.get("vague_flags") or []),
        audit_flags=list(doc.get("audit_flags") or []),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


# ---------------------------------------------------------------------------------- stateless analysis API
async def analyze(raw_request: str, client_reply: str | None = None) -> tuple[dict[str, Any], bool, str]:
    kind = "analyze" if not client_reply else "analyze+reply"
    key = compute_input_hash(kind, raw_request, client_reply)

    async def compute() -> dict[str, Any]:
        ai = get_ai_client()
        raw = await ai.analyze_brief(raw_request) if not client_reply else await ai.update_brief(raw_request, client_reply, None)
        return normalize_brief(raw)

    result, cached = await get_or_compute(key, kind, compute)
    return result, cached, key


async def update_reply(raw_request: str, client_reply: str, previous_brief: dict[str, Any] | None) -> tuple[dict[str, Any], bool, str]:
    key = compute_input_hash("update", raw_request, client_reply, previous_brief)

    async def compute() -> dict[str, Any]:
        raw = await get_ai_client().update_brief(raw_request, client_reply, previous_brief)
        return normalize_brief(raw)

    result, cached = await get_or_compute(key, "update", compute)
    return result, cached, key


# ---------------------------------------------------------------------------------- persisted CRUD
async def create_and_analyze_brief(user_id: UUID, raw_request: str, client_reply: str | None = None) -> BriefOut:
    doc, _, _ = await analyze(raw_request, client_reply)
    title = str(doc.get("title") or raw_request.strip().splitlines()[0][:80] or "Untitled project")
    score = int(doc.get("readiness_score") or 0)
    status = "verified" if score >= 80 else "analysed"
    row = await db.fetchrow(
        """insert into briefs (owner_id, title, original_text, document, readiness_score, status)
           values ($1, $2, $3, $4::jsonb, $5, $6)
           returning id, owner_id, title, original_text, replies, document, readiness_score, status, created_at, updated_at""",
        user_id, title[:200], raw_request, doc, score, status,
    )
    return _row_to_brief_out(row)


async def list_briefs(user_id: UUID) -> list[BriefOut]:
    rows = await db.fetch(
        """select b.id, b.owner_id, b.title, b.original_text, b.replies, b.document, b.readiness_score,
                  b.status, b.created_at, b.updated_at,
                  (select t.id from tickets t where t.brief_id = b.id order by t.created_at desc limit 1) as ticket_id
             from briefs b
            where b.owner_id = $1
            order by b.created_at desc""",
        user_id,
    )
    return [_row_to_brief_out(r, r["ticket_id"]) for r in rows]


async def get_brief(brief_id: UUID, user_id: UUID) -> BriefOut:
    row = await db.fetchrow(
        """select b.id, b.owner_id, b.title, b.original_text, b.replies, b.document, b.readiness_score,
                  b.status, b.created_at, b.updated_at,
                  (select t.id from tickets t where t.brief_id = b.id order by t.created_at desc limit 1) as ticket_id
             from briefs b
            where b.id = $1 and b.owner_id = $2""",
        brief_id, user_id,
    )
    if row is None:
        raise HTTPException(404, "Brief not found")
    return _row_to_brief_out(row, row["ticket_id"])


async def add_reply_to_brief(brief_id: UUID, user_id: UUID, reply_text: str) -> BriefOut:
    row = await db.fetchrow(
        "select id, owner_id, title, original_text, replies, document, readiness_score, status from briefs where id = $1 and owner_id = $2",
        brief_id, user_id,
    )
    if row is None:
        raise HTTPException(404, "Brief not found")
    doc, _, _ = await update_reply(row["original_text"], reply_text, dict(row["document"] or {}))
    replies = list(row["replies"] or [])
    replies.append({"id": str(uuid4()), "text": reply_text, "created_at": datetime.now(timezone.utc).isoformat()})
    score = int(doc.get("readiness_score") or 0)
    next_status = row["status"]
    if next_status in ("analysed", "clarifying", "verified"):
        next_status = "verified" if score >= 80 else "clarifying"
    updated = await db.fetchrow(
        """update briefs set replies = $2::jsonb, document = $3::jsonb, readiness_score = $4, status = $5
            where id = $1
            returning id, owner_id, title, original_text, replies, document, readiness_score, status, created_at, updated_at""",
        brief_id, replies, doc, score, next_status,
    )
    tid = await db.fetchval("select id from tickets where brief_id = $1 order by created_at desc limit 1", brief_id)
    return _row_to_brief_out(updated, tid)


async def patch_brief(brief_id: UUID, user_id: UUID, *, title: str | None = None, deliverables: list[dict[str, Any]] | None = None) -> BriefOut:
    row = await db.fetchrow("select id, title, document from briefs where id = $1 and owner_id = $2", brief_id, user_id)
    if row is None:
        raise HTTPException(404, "Brief not found")
    doc = dict(row["document"] or {})
    new_title = title.strip() if title is not None else row["title"]
    if deliverables is not None:
        doc["deliverables"] = deliverables
    doc["title"] = new_title
    updated = await db.fetchrow(
        """update briefs set title = $2, document = $3::jsonb where id = $1
           returning id, owner_id, title, original_text, replies, document, readiness_score, status, created_at, updated_at""",
        brief_id, new_title, doc,
    )
    tid = await db.fetchval("select id from tickets where brief_id = $1 order by created_at desc limit 1", brief_id)
    return _row_to_brief_out(updated, tid)


async def delete_brief(brief_id: UUID, user_id: UUID) -> None:
    """Delete a persisted brief owned by `user_id`."""
    deleted_id = await db.fetchval(
        "delete from briefs where id = $1 and owner_id = $2 returning id",
        brief_id, user_id,
    )
    if deleted_id is None:
        raise HTTPException(404, "Brief not found")
