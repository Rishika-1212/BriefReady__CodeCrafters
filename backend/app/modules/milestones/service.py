"""Deliverable-linked milestone progress tracking (no payment gateway / escrow).

State machine:
    pending -> in_progress -> submitted -> accepted | revision_requested
    revision_requested -> submitted

Rules:
    * Max revision rounds defaults to 2 (milestone.max_revisions).
    * Submitting sets `auto_accept_at = now() + 7 days`.
    * Accepting all milestones completes the project (ticket -> completed, server -> completed).
"""
from __future__ import annotations

import logging
from typing import Any
from uuid import UUID

import asyncpg
from fastapi import HTTPException

from app.core.config import get_settings
from app.core.db import db
from app.modules.milestones.schemas import (
    MilestoneCreate, MilestoneOut, ReviewMilestoneRequest, SubmitMilestoneRequest,
)
from app.modules.servers.service import MILESTONE_CREATABLE_STATES, require_member
from app.modules.tickets.schemas import TicketStatus
from app.modules.tickets.service import apply_transition

logger = logging.getLogger(__name__)
_MS_COLS = (
    "id, server_id, brief_item_id, title, description, position, status, due_date, "
    "submission_note, submission_url, revision_note, revision_count, max_revisions, "
    "is_change_request, started_at, submitted_at, auto_accept_at, accepted_at, auto_accepted, created_at"
)


async def _lock_context(conn: Any, server_id: UUID) -> asyncpg.Record:
    """Lock order everywhere: ticket -> milestone(s). Returns server + ticket fields."""
    row = await conn.fetchrow(
        """select s.id as server_id, s.owner_id, s.freelancer_id, s.ticket_id, t.status as ticket_status
             from servers s join tickets t on t.id = s.ticket_id
            where s.id = $1 for update of t""",
        server_id,
    )
    if row is None:
        raise HTTPException(404, "Server not found")
    return row


async def _post_system_message(conn: Any, server_id: UUID, content: str, metadata: dict[str, Any]) -> None:
    await conn.execute(
        """insert into messages (channel_id, server_id, kind, content, metadata)
           select id, $1, 'system', $2, $3::jsonb
             from channels where server_id = $1 and kind = 'deliverables' limit 1""",
        server_id, content, metadata,
    )


async def _milestone_counts(conn: Any, server_id: UUID) -> asyncpg.Record:
    return await conn.fetchrow(
        """select count(*)::int as total,
                  count(*) filter (where status in ('pending', 'in_progress', 'revision_requested'))::int as not_submitted,
                  count(*) filter (where status <> 'accepted')::int as unaccepted
             from milestones where server_id = $1""",
        server_id,
    )


async def _load_milestone_ctx(conn: Any, milestone_id: UUID, user_id: UUID) -> tuple[asyncpg.Record, asyncpg.Record]:
    server_id = await conn.fetchval("select server_id from milestones where id = $1", milestone_id)
    if server_id is None:
        raise HTTPException(404, "Milestone not found")
    await require_member(conn, server_id, user_id)
    ctx = await _lock_context(conn, server_id)
    m = await conn.fetchrow(f"select {_MS_COLS} from milestones where id = $1 for update", milestone_id)
    return ctx, m


# ----------------------------------------------------------------------------- CRUD & transitions
async def create_milestone(server_id: UUID, user_id: UUID, body: MilestoneCreate) -> MilestoneOut:
    async with db.transaction() as conn:
        await require_member(conn, server_id, user_id)
        ctx = await _lock_context(conn, server_id)
        if ctx["ticket_status"] not in MILESTONE_CREATABLE_STATES:
            raise HTTPException(409, f"Milestones can only be added while the project is assigned/in_progress (now '{ctx['ticket_status']}')")
        row = await conn.fetchrow(
            f"""insert into milestones (server_id, title, description, due_date, position, created_by)
                values ($1, $2, $3, $4, (select coalesce(max(position), 0) + 1 from milestones where server_id = $1), $5)
                returning {_MS_COLS}""",
            server_id, body.title.strip(), body.description.strip(), body.due_date, user_id,
        )
    return MilestoneOut.model_validate(dict(row))


async def list_milestones(server_id: UUID, user_id: UUID) -> list[MilestoneOut]:
    await require_member(db, server_id, user_id)
    rows = await db.fetch(f"select {_MS_COLS} from milestones where server_id = $1 order by position, created_at", server_id)
    return [MilestoneOut.model_validate(dict(r)) for r in rows]


async def start_milestone(milestone_id: UUID, user_id: UUID) -> MilestoneOut:
    """pending -> in_progress (freelancer only)."""
    async with db.transaction() as conn:
        ctx, m = await _load_milestone_ctx(conn, milestone_id, user_id)
        if ctx["freelancer_id"] != user_id:
            raise HTTPException(403, "Only the project freelancer can start a milestone")
        if m["status"] != "pending":
            raise HTTPException(409, f"Only pending milestones can be started (this one is '{m['status']}')")
        if ctx["ticket_status"] not in (TicketStatus.ASSIGNED.value, TicketStatus.IN_PROGRESS.value):
            raise HTTPException(409, f"Project is '{ctx['ticket_status']}'; milestone cannot be started")

        row = await conn.fetchrow(
            f"update milestones set status = 'in_progress', started_at = now() where id = $1 and status = 'pending' returning {_MS_COLS}",
            milestone_id,
        )
        if ctx["ticket_status"] == TicketStatus.ASSIGNED.value:
            await apply_transition(conn, ctx["ticket_id"], TicketStatus.ASSIGNED, TicketStatus.IN_PROGRESS)
        await _post_system_message(conn, ctx["server_id"], f"Work started on milestone: {m['title']}", {"milestone_id": str(milestone_id), "event": "started"})
    return MilestoneOut.model_validate(dict(row))


async def submit_milestone(milestone_id: UUID, user_id: UUID, body: SubmitMilestoneRequest) -> MilestoneOut:
    """in_progress | revision_requested -> submitted (freelancer only); sets 7-day auto_accept_at."""
    days = get_settings().auto_accept_days
    async with db.transaction() as conn:
        ctx, m = await _load_milestone_ctx(conn, milestone_id, user_id)
        if ctx["freelancer_id"] != user_id:
            raise HTTPException(403, "Only the project freelancer can submit deliverables")
        if m["status"] not in ("in_progress", "revision_requested"):
            raise HTTPException(409, f"Only in_progress or revision_requested milestones can be submitted (this one is '{m['status']}')")
        if ctx["ticket_status"] not in (TicketStatus.ASSIGNED.value, TicketStatus.IN_PROGRESS.value):
            raise HTTPException(409, f"Project is '{ctx['ticket_status']}'; work cannot be submitted")

        if ctx["ticket_status"] == TicketStatus.ASSIGNED.value:
            await apply_transition(conn, ctx["ticket_id"], TicketStatus.ASSIGNED, TicketStatus.IN_PROGRESS)

        row = await conn.fetchrow(
            f"""update milestones
                   set status = 'submitted',
                       submitted_at = now(),
                       auto_accept_at = now() + make_interval(days => $4),
                       submission_note = $2,
                       submission_url = $3
                 where id = $1 and status in ('in_progress', 'revision_requested')
                 returning {_MS_COLS}""",
            milestone_id, body.note.strip(), str(body.url) if body.url else None, days,
        )
        counts = await _milestone_counts(conn, ctx["server_id"])
        if counts["not_submitted"] == 0:
            await apply_transition(conn, ctx["ticket_id"], TicketStatus.IN_PROGRESS, TicketStatus.DELIVERED)
        await _post_system_message(
            conn, ctx["server_id"],
            f"Deliverable submitted for review: {m['title']} (auto-accepts in {days} days if unreviewed)",
            {"milestone_id": str(milestone_id), "event": "submitted"},
        )
    return MilestoneOut.model_validate(dict(row))


async def _complete_server_if_all_accepted(conn: Any, ctx: asyncpg.Record) -> bool:
    counts = await _milestone_counts(conn, ctx["server_id"])
    if counts["total"] == 0 or counts["unaccepted"] > 0:
        return False
    status = TicketStatus(ctx["ticket_status"])
    if status is TicketStatus.ASSIGNED:
        await apply_transition(conn, ctx["ticket_id"], status, TicketStatus.IN_PROGRESS)
        status = TicketStatus.IN_PROGRESS
    if status is TicketStatus.IN_PROGRESS:
        await apply_transition(conn, ctx["ticket_id"], status, TicketStatus.DELIVERED)
        status = TicketStatus.DELIVERED
    if status is TicketStatus.DELIVERED:
        await apply_transition(conn, ctx["ticket_id"], status, TicketStatus.COMPLETED)
    await conn.execute("update tickets set completed_at = coalesce(completed_at, now()) where id = $1", ctx["ticket_id"])
    await conn.execute("update servers set status = 'completed' where id = $1", ctx["server_id"])
    await conn.execute(
        "update briefs set status = 'completed' where id = (select brief_id from tickets where id = $1)",
        ctx["ticket_id"],
    )
    await conn.execute("select recompute_freelancer_stats($1)", ctx["freelancer_id"])
    return True


async def review_milestone(milestone_id: UUID, user_id: UUID, body: ReviewMilestoneRequest) -> MilestoneOut:
    """Client reviews a submitted milestone: accept OR request_revision (within max_revisions)."""
    async with db.transaction() as conn:
        ctx, m = await _load_milestone_ctx(conn, milestone_id, user_id)
        if ctx["owner_id"] != user_id:
            raise HTTPException(403, "Only the project owner can review deliverables")
        if m["status"] != "submitted":
            raise HTTPException(409, f"Only submitted milestones can be reviewed (this one is '{m['status']}')")
        if ctx["ticket_status"] not in (TicketStatus.IN_PROGRESS.value, TicketStatus.DELIVERED.value):
            raise HTTPException(409, f"Project is '{ctx['ticket_status']}'; milestone cannot be reviewed")

        if body.action == "accept":
            row = await conn.fetchrow(
                f"""update milestones
                       set status = 'accepted', accepted_at = now(), auto_accepted = false, auto_accept_at = null
                     where id = $1 and status = 'submitted'
                     returning {_MS_COLS}""",
                milestone_id,
            )
            completed = await _complete_server_if_all_accepted(conn, ctx)
            await _post_system_message(
                conn, ctx["server_id"],
                f"Milestone accepted: {m['title']}" + (" — project completed!" if completed else ""),
                {"milestone_id": str(milestone_id), "event": "accepted", "project_completed": completed},
            )
            return MilestoneOut.model_validate(dict(row))

        # ---- request_revision
        if m["revision_count"] >= m["max_revisions"]:
            raise HTTPException(
                409,
                f"Maximum revision rounds ({m['max_revisions']}) reached for this milestone. "
                "Accept the deliverable or raise a dispute.",
            )
        note = (body.note or "").strip()
        if not note:
            raise HTTPException(422, "Provide a revision note explaining what needs to change")

        row = await conn.fetchrow(
            f"""update milestones
                   set status = 'revision_requested',
                       revision_count = revision_count + 1,
                       revision_note = $2,
                       auto_accept_at = null
                 where id = $1 and status = 'submitted'
                 returning {_MS_COLS}""",
            milestone_id, note,
        )
        if ctx["ticket_status"] == TicketStatus.DELIVERED.value:
            await apply_transition(conn, ctx["ticket_id"], TicketStatus.DELIVERED, TicketStatus.IN_PROGRESS)
        await _post_system_message(
            conn, ctx["server_id"],
            f"Revision requested ({row['revision_count']}/{row['max_revisions']}) for {m['title']}: {note}",
            {"milestone_id": str(milestone_id), "event": "revision_requested", "revision_count": row["revision_count"]},
        )
        return MilestoneOut.model_validate(dict(row))


async def auto_accept_due_milestones() -> int:
    """Accept all submitted milestones whose 7-day auto_accept_at deadline has passed."""
    due_ids = await db.fetch(
        "select id from milestones where status = 'submitted' and auto_accept_at is not null and auto_accept_at <= now() order by auto_accept_at limit 50"
    )
    accepted = 0
    for rec in due_ids:
        mid = rec["id"]
        async with db.transaction() as conn:
            m = await conn.fetchrow(f"select {_MS_COLS} from milestones where id = $1 for update skip locked", mid)
            if m is None or m["status"] != "submitted" or m["auto_accept_at"] is None:
                continue
            ctx = await _lock_context(conn, m["server_id"])
            if ctx["ticket_status"] not in (TicketStatus.IN_PROGRESS.value, TicketStatus.DELIVERED.value):
                continue
            await conn.execute(
                "update milestones set status = 'accepted', accepted_at = now(), auto_accepted = true, auto_accept_at = null where id = $1",
                mid,
            )
            completed = await _complete_server_if_all_accepted(conn, ctx)
            await _post_system_message(
                conn, ctx["server_id"],
                f"Milestone auto-accepted after 7 days: {m['title']}" + (" — project completed!" if completed else ""),
                {"milestone_id": str(mid), "event": "auto_accepted", "project_completed": completed},
            )
            accepted += 1
    return accepted
