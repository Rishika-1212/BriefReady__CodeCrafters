"""Batched scope-drift detector.

One job per channel (debounced by the DB trigger). Each run:
  * is rate-limited to 1 check / channel / SCOPE_CHECK_MIN_INTERVAL_S (30s) – early runs are rescheduled,
  * batches ALL unread user messages of the channel into a single AI call,
  * compares them with the CONFIRMED brief items; messages that merely resolve an existing TBC item are ignored
    unless they also introduce new, unrequested scope,
  * only keeps findings whose evidence quote appears VERBATIM in the cited message,
  * writes `scope_flag` messages that members can accept / dismiss.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from app.core.ai_client import AIEngineError, get_ai_client
from app.core.config import get_settings
from app.core.db import db, enqueue_job
from app.worker.jobs import Reschedule

logger = logging.getLogger(__name__)

BATCH_SIZE = 100
MAX_FLAGS_PER_BATCH = 5
MIN_MESSAGE_CHARS = 12
MIN_QUOTE_CHARS = 6
MAX_MESSAGE_CHARS_FOR_AI = 1500
ACTIVE_PROJECT_STATES = ("assigned", "in_progress", "delivered")


# ---------------------------------------------------------------------------------- pure logic (unit-tested)
def collapse_ws(text: str) -> str:
    return " ".join(text.split())


def quote_is_verbatim(quote: Any, content: str, min_len: int = MIN_QUOTE_CHARS) -> bool:
    """Evidence must be copied character-for-character from the message (whitespace differences ignored)."""
    if not isinstance(quote, str):
        return False
    q = collapse_ws(quote)
    return len(q) >= min_len and q in collapse_ws(content)


def split_brief_items(brief: dict[str, Any]) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    confirmed, tbc = [], []
    for item in brief.get("items", []):
        slim = {"id": str(item.get("id", "")), "text": str(item.get("text", ""))}
        (tbc if item.get("status") == "tbc" else confirmed).append(slim)
    return confirmed, tbc


def verify_findings(
    findings: list[Any], messages_by_id: dict[str, str], tbc_ids: set[str], already_flagged: set[str], max_flags: int = MAX_FLAGS_PER_BATCH,
) -> list[dict[str, Any]]:
    """Drop everything that isn't trustworthy: unknown message ids, non-verbatim quotes, empty proposals,
    TBC-resolutions without new scope, already-flagged messages and duplicates."""
    accepted: list[dict[str, Any]] = []
    seen: set[str] = set(already_flagged)
    for f in findings:
        if not isinstance(f, dict):
            continue
        mid = str(f.get("message_id", ""))
        if mid not in messages_by_id or mid in seen:
            continue
        if not quote_is_verbatim(f.get("quote"), messages_by_id[mid]):
            logger.info("dropping finding for %s: quote is not verbatim", mid)
            continue
        proposed = str(f.get("proposed_item") or "").strip()
        if not proposed:
            continue
        resolves = f.get("resolves_tbc_item_id")
        resolves = str(resolves) if resolves else None
        adds_new = f.get("adds_new_scope")
        adds_new = (resolves is None) if adds_new is None else bool(adds_new)
        if not adds_new:                      # answering an existing TBC question (or not new work) is not scope drift
            continue
        if resolves is not None and resolves not in tbc_ids:
            resolves = None                   # engine referenced an unknown TBC item; keep the flag, drop the link
        seen.add(mid)
        accepted.append({
            "message_id": mid,
            "quote": collapse_ws(f["quote"]),
            "reason": str(f.get("reason") or "")[:1000],
            "explanation": str(f.get("explanation") or f.get("reason") or "")[:1000],
            "change_type": str(f.get("change_type") or "addition")[:30],
            "proposed_item": proposed[:2000],
            "resolves_tbc_item_id": resolves,
            "adds_new_scope": True,
        })
        if len(accepted) >= max_flags:
            break
    return accepted


# ---------------------------------------------------------------------------------- job handler
async def scope_check(job: dict[str, Any]) -> None:
    settings = get_settings()
    channel_id = UUID(str(job["payload"]["channel_id"]))
    min_interval = settings.scope_check_min_interval_s

    ch = await db.fetchrow(
        """select c.id, c.server_id, s.brief, t.status as ticket_status from channels c
             join servers s on s.id = c.server_id join tickets t on t.id = s.ticket_id where c.id = $1""", channel_id,
    )
    if ch is None or ch["ticket_status"] not in ACTIVE_PROJECT_STATES:
        return

    state = await db.fetchrow(
        "select last_seq, extract(epoch from (now() - last_checked_at))::float8 as age_s from channel_scope_state where channel_id = $1", channel_id
    )
    last_seq = state["last_seq"] if state else 0
    if state and state["age_s"] is not None and state["age_s"] < min_interval:   # max 1 check / channel / 30s
        raise Reschedule(datetime.now(timezone.utc) + timedelta(seconds=min_interval - state["age_s"] + 0.5))

    rows = await db.fetch(
        """select m.id, m.seq, m.content, m.author_id, coalesce(ms.role, 'member') as role
             from messages m left join memberships ms on ms.server_id = m.server_id and ms.user_id = m.author_id
            where m.channel_id = $1 and m.seq > $2 and m.kind = 'user' order by m.seq limit $3""",
        channel_id, last_seq, BATCH_SIZE,
    )
    if not rows:
        return
    max_seq = rows[-1]["seq"]

    candidates = [r for r in rows if len(r["content"].strip()) >= MIN_MESSAGE_CHARS]   # skip "ok", "thanks" -> saves quota
    created = 0
    if candidates:
        confirmed, tbc = split_brief_items(ch["brief"])
        ai_messages = [{"id": str(r["id"]), "author_role": r["role"], "content": r["content"][:MAX_MESSAGE_CHARS_FOR_AI]} for r in candidates]
        try:
            findings = await get_ai_client().detect_scope_drift(
                {"summary": ch["brief"].get("summary", ""), "confirmed_items": confirmed, "tbc_items": tbc}, ai_messages
            )
        except AIEngineError:
            raise  # worker retries with backoff; cursor not advanced
        by_id = {str(r["id"]): r for r in candidates}
        flagged = await db.fetch(
            "select metadata ->> 'source_message_id' as mid from messages where channel_id = $1 and kind = 'scope_flag'", channel_id
        )
        verified = verify_findings(
            findings, {k: v["content"] for k, v in by_id.items()}, {i["id"] for i in tbc}, {r["mid"] for r in flagged if r["mid"]}
        )
        for f in verified:
            src = by_id[f["message_id"]]
            await db.execute(
                """insert into messages (channel_id, server_id, author_id, kind, content, metadata)
                   values ($1, $2, null, 'scope_flag', $3, $4::jsonb)""",
                channel_id, ch["server_id"], f"Possible scope change: {f['proposed_item']}",
                {"status": "open", "source_message_id": f["message_id"], "source_author_id": str(src["author_id"]) if src["author_id"] else None,
                 "quote": f["quote"], "reason": f["reason"], "explanation": f["explanation"], "change_type": f["change_type"],
                 "proposed_item": f["proposed_item"], "change_title": f["proposed_item"],
                 "resolves_tbc_item_id": f["resolves_tbc_item_id"], "adds_new_scope": True},
            )
            created += 1

    await db.execute(
        """insert into channel_scope_state (channel_id, last_seq, last_checked_at) values ($1, $2, now())
           on conflict (channel_id) do update set last_seq = greatest(channel_scope_state.last_seq, excluded.last_seq), last_checked_at = now()""",
        channel_id, max_seq,
    )
    logger.info("scope_check channel=%s messages=%d analysed=%d flags=%d", channel_id, len(rows), len(candidates), created)

    if len(rows) == BATCH_SIZE:  # more unread messages remain
        await enqueue_job(
            db, "scope_check", {"channel_id": str(channel_id)}, run_at=datetime.now(timezone.utc) + timedelta(seconds=min_interval),
            dedupe_key=f"scope_check:{channel_id}",
        )
