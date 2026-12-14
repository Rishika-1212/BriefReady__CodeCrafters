"""Async polling worker for the Postgres `jobs` queue.

    python -m app.worker.run

* Claims jobs with `FOR UPDATE SKIP LOCKED` (safe to run many workers).
* Retries failures with exponential backoff up to `max_attempts`, then marks them `failed`.
* A handler may raise `Reschedule(run_at)` to defer itself without burning an attempt.
* Jobs stuck in `running` (crashed worker) are recovered after 10 minutes.
"""
from __future__ import annotations

import asyncio
import logging
import os
import signal
import socket
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

import asyncpg

from app.core.config import get_settings
from app.core.db import db
from app.worker.jobs import Reschedule
from app.worker.jobs.auto_accept import auto_accept_milestones
from app.worker.jobs.embeddings import compute_freelancer_embedding, compute_ticket_embedding
from app.worker.jobs.proposal_expiry import expire_pending_proposals
from app.worker.jobs.scope_check import scope_check
from app.modules.uploads.service import sweep_orphan_uploads

logger = logging.getLogger("worker")
Handler = Callable[[dict[str, Any]], Awaitable[None]]

HANDLERS: dict[str, Handler] = {
    "compute_ticket_embedding": compute_ticket_embedding,
    "compute_freelancer_embedding": compute_freelancer_embedding,
    "scope_check": scope_check,
    "auto_accept_milestones": auto_accept_milestones,
    "expire_pending_proposals": expire_pending_proposals,
}
STALE_AFTER = timedelta(minutes=10)
WORKER_ID = f"{socket.gethostname()}:{os.getpid()}"

CLAIM_SQL = """
update jobs set status = 'running', locked_at = now(), locked_by = $1, attempts = attempts + 1, updated_at = now()
 where id in (select id from jobs where status = 'pending' and run_at <= now() order by run_at, id for update skip locked limit $2)
returning id, type, payload, attempts, max_attempts
"""


async def claim_jobs(limit: int) -> list[dict[str, Any]]:
    return [dict(r) for r in await db.fetch(CLAIM_SQL, WORKER_ID, limit)]


async def _requeue(job_id: int, run_at: datetime, *, error: str | None = None, refund_attempt: bool = False) -> None:
    try:
        await db.execute(
            """update jobs set status = 'pending', run_at = $2, locked_at = null, locked_by = null, updated_at = now(),
                      last_error = coalesce($3, last_error), attempts = case when $4 then greatest(attempts - 1, 0) else attempts end
                where id = $1""", job_id, run_at, error, refund_attempt,
        )
    except asyncpg.UniqueViolationError:
        # a newer pending job with the same dedupe_key already exists (e.g. a new chat message) -> this one is superseded
        await db.execute("update jobs set status = 'done', locked_at = null, locked_by = null, updated_at = now(), last_error = 'superseded' where id = $1", job_id)


async def process_job(job: dict[str, Any]) -> None:
    jid, jtype = job["id"], job["type"]
    handler = HANDLERS.get(jtype)
    if handler is None:
        await db.execute("update jobs set status = 'failed', last_error = $2, updated_at = now() where id = $1", jid, f"no handler for {jtype}")
        logger.error("job %s: unknown type %s", jid, jtype)
        return
    try:
        async with asyncio.timeout(get_settings().worker_job_timeout_s):
            await handler(job)
    except Reschedule as r:
        await _requeue(jid, r.run_at, refund_attempt=True)
        return
    except Exception as exc:  # noqa: BLE001 - any handler failure goes through the retry policy
        msg = f"{type(exc).__name__}: {exc}"[:2000]
        if job["attempts"] >= job["max_attempts"]:
            await db.execute("update jobs set status = 'failed', last_error = $2, locked_at = null, updated_at = now() where id = $1", jid, msg)
            logger.error("job %s (%s) failed permanently: %s", jid, jtype, msg)
        else:
            delay = min(300, 5 * 2 ** (job["attempts"] - 1))
            await _requeue(jid, datetime.now(timezone.utc) + timedelta(seconds=delay), error=msg)
            logger.warning("job %s (%s) failed (attempt %d/%d), retry in %ss: %s", jid, jtype, job["attempts"], job["max_attempts"], delay, msg)
        return
    await db.execute("update jobs set status = 'done', locked_at = null, locked_by = null, last_error = null, updated_at = now() where id = $1", jid)


async def recover_stale_jobs() -> None:
    rows = await db.fetch(
        "select id from jobs where status = 'running' and locked_at < now() - make_interval(secs => $1)", STALE_AFTER.total_seconds()
    )
    for r in rows:
        logger.warning("recovering stale job %s", r["id"])
        await _requeue(r["id"], datetime.now(timezone.utc))


async def worker_loop(stop: asyncio.Event) -> None:
    s = get_settings()
    running: set[asyncio.Task[None]] = set()
    last_recovery = 0.0
    last_auto_accept = 0.0
    last_upload_sweep = 0.0
    last_proposal_expiry = 0.0
    loop = asyncio.get_running_loop()
    while not stop.is_set():
        now_t = loop.time()
        if now_t - last_recovery > 60:
            last_recovery = now_t
            try:
                await recover_stale_jobs()
            except Exception:  # noqa: BLE001
                logger.exception("stale job recovery failed")
        if now_t - last_auto_accept >= s.auto_accept_sweep_interval_s:
            last_auto_accept = now_t
            try:
                await auto_accept_milestones()
            except Exception:  # noqa: BLE001
                logger.exception("auto-accept milestone sweep failed")
        if now_t - last_upload_sweep >= s.upload_orphan_sweep_interval_s:
            last_upload_sweep = now_t
            try:
                await sweep_orphan_uploads()
            except Exception:  # noqa: BLE001
                logger.exception("orphan upload sweep failed")
        if now_t - last_proposal_expiry >= s.auto_accept_sweep_interval_s:
            last_proposal_expiry = now_t
            try:
                await expire_pending_proposals()
            except Exception:  # noqa: BLE001
                logger.exception("proposal expiry sweep failed")
        free = s.worker_concurrency - len(running)
        if free <= 0:
            await asyncio.wait(running, return_when=asyncio.FIRST_COMPLETED)
            continue
        try:
            jobs = await claim_jobs(free)
        except Exception:  # noqa: BLE001 - DB hiccup: back off, keep running
            logger.exception("claim failed")
            jobs = []
            await _sleep_or_stop(stop, 5)
            continue
        for job in jobs:
            task = asyncio.create_task(process_job(job))
            running.add(task)
            task.add_done_callback(running.discard)
        if not jobs:
            await _sleep_or_stop(stop, s.worker_poll_interval_s)
    if running:
        logger.info("draining %d in-flight job(s)...", len(running))
        await asyncio.gather(*running, return_exceptions=True)


async def _sleep_or_stop(stop: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop.wait(), timeout=seconds)
    except asyncio.TimeoutError:
        pass


async def main() -> None:
    s = get_settings()
    logging.basicConfig(level=s.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    await db.connect()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:  # Windows
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop.set))
    logger.info("worker %s started (concurrency=%d, handlers=%s)", WORKER_ID, s.worker_concurrency, ", ".join(HANDLERS))
    try:
        await worker_loop(stop)
    finally:
        await db.disconnect()
        logger.info("worker stopped")


if __name__ == "__main__":
    asyncio.run(main())
