"""Tickets, state machine, AI Proposal Copilot, proposals, withdrawal, and admin disputes."""
from __future__ import annotations

import logging
from typing import Any, Iterable
from uuid import UUID

import asyncpg
from fastapi import HTTPException

from app.core.ai_client import get_ai_client
from app.core.auth import AuthUser
from app.core.db import db, enqueue_job
from app.modules.search import service as search_service
from app.modules.brief.deliverables import clean_deliverables
from app.modules.tickets.schemas import (
    AcceptProposalResponse, AdminDisputeResolveRequest, DeclineProposalResponse, DisputeCreateRequest, DisputeOut,
    ItemCountsOut, ProposalCreate, ProposalDraftResponse, ProposalOut, TicketCreate,
    TicketListResponse, TicketMatchesResponse, TicketOut, TicketStatus, TicketSummary,
    WithdrawProposalResponse,
)

logger = logging.getLogger(__name__)
S = TicketStatus

MAX_OPEN_TICKETS_PER_CLIENT = 5
MAX_PROPOSALS_PER_DAY_PER_FREELANCER = 10

# =============================================================================== state machine
# KEEP IN SYNC with public.ticket_transition_allowed() in supabase/migrations/002_tickets_and_proposals.sql.
TRANSITIONS: dict[TicketStatus, frozenset[TicketStatus]] = {
    S.DRAFT: frozenset({S.OPEN, S.CANCELLED}),
    S.OPEN: frozenset({S.ASSIGNED, S.CANCELLED}),
    S.ASSIGNED: frozenset({S.OPEN, S.IN_PROGRESS, S.CANCELLED, S.DISPUTED}),
    S.IN_PROGRESS: frozenset({S.DELIVERED, S.CANCELLED, S.DISPUTED}),
    S.DELIVERED: frozenset({S.IN_PROGRESS, S.COMPLETED, S.DISPUTED}),
    S.DISPUTED: frozenset({S.IN_PROGRESS, S.COMPLETED, S.CANCELLED}),
    S.COMPLETED: frozenset(),
    S.CANCELLED: frozenset(),
}


class IllegalTransitionError(Exception):
    """Raised for an illegal ticket status change. Mapped to HTTP 400 in app.main."""

    def __init__(self, current: str, target: str) -> None:
        self.current, self.target = current, target
        super().__init__(f"Illegal ticket transition: {current} -> {target}")


def can_transition(current: str | TicketStatus, target: str | TicketStatus) -> bool:
    try:
        return TicketStatus(target) in TRANSITIONS[TicketStatus(current)]
    except (ValueError, KeyError):
        return False


def assert_transition(current: str | TicketStatus, target: str | TicketStatus) -> None:
    if not can_transition(current, target):
        raise IllegalTransitionError(str(current), str(target))


def allowed_targets(current: str | TicketStatus) -> frozenset[TicketStatus]:
    return TRANSITIONS.get(TicketStatus(current), frozenset())


OWNER, FREELANCER = "owner", "freelancer"
MANUAL_TRANSITION_ROLES: dict[tuple[TicketStatus, TicketStatus], frozenset[str]] = {
    (S.ASSIGNED, S.IN_PROGRESS): frozenset({OWNER, FREELANCER}),
    (S.DRAFT, S.CANCELLED): frozenset({OWNER}),
    (S.OPEN, S.CANCELLED): frozenset({OWNER}),
    (S.ASSIGNED, S.CANCELLED): frozenset({OWNER}),
    (S.IN_PROGRESS, S.CANCELLED): frozenset({OWNER}),
    (S.ASSIGNED, S.DISPUTED): frozenset({OWNER, FREELANCER}),
    (S.IN_PROGRESS, S.DISPUTED): frozenset({OWNER, FREELANCER}),
    (S.DELIVERED, S.DISPUTED): frozenset({OWNER, FREELANCER}),
}

TICKET_COLS = """id, owner_id, brief_id, title, brief, readiness_score, skills, budget_min, budget_max, deadline, status,
                 assigned_freelancer_id, agreed_price, published_at, created_at, updated_at"""


def _brief_counts(brief: dict[str, Any] | None) -> tuple[ItemCountsOut, int, float]:
    items = (brief or {}).get("items") or []
    confirmed = 0
    unclear = 0
    missing = 0
    for i in items:
        st = str(i.get("status", "tbc")).lower()
        ui = str(i.get("ui_status", "")).lower()
        if st in ("confirmed", "change_request"):
            confirmed += 1
        elif ui == "missing":
            missing += 1
        else:
            unclear += 1
    tbc = unclear + missing
    total = confirmed + tbc
    factor = round(tbc / total, 3) if total > 0 else 0.0
    return ItemCountsOut(confirmed=confirmed, unclear=unclear, missing=missing), tbc, factor


def _enrich_ticket_row(row: Any, *, include_brief: bool = True, my_proposal: ProposalOut | None = None) -> dict[str, Any]:
    d = dict(row)
    counts, tbc_count, tbc_factor = _brief_counts(d.get("brief"))
    d["counts"] = counts
    d["tbc_count"] = tbc_count
    d["tbc_factor"] = tbc_factor
    if my_proposal is not None:
        d["my_proposal"] = my_proposal
    if not include_brief:
        d.pop("brief", None)
    return d


async def apply_transition(conn: Any, ticket_id: UUID, current: str | TicketStatus, target: TicketStatus) -> asyncpg.Record:
    """Validated compare-and-swap status change. Caller should hold the ticket row lock (SELECT ... FOR UPDATE)."""
    assert_transition(current, target)
    row = await conn.fetchrow(
        f"update tickets set status = $3 where id = $1 and status = $2 returning {TICKET_COLS}",
        ticket_id, str(current), target.value,
    )
    if row is None:
        raise HTTPException(409, "Ticket state changed concurrently; reload and retry")
    return row


async def _enforce_open_ticket_cap(conn: Any, owner_id: UUID) -> None:
    open_count = await conn.fetchval(
        "select count(*) from tickets where owner_id = $1 and status = 'open'", owner_id
    )
    if open_count >= MAX_OPEN_TICKETS_PER_CLIENT:
        raise HTTPException(
            409,
            f"You already have {open_count} open tickets (max {MAX_OPEN_TICKETS_PER_CLIENT} allowed). "
            "Close or cancel an existing ticket before publishing another.",
        )


# =============================================================================== tickets
async def create_ticket(user: AuthUser, body: TicketCreate) -> TicketOut:
    async with db.transaction() as conn:
        if body.brief_id is not None:
            b = await conn.fetchrow(
                "select id, owner_id, title, original_text, document, readiness_score from briefs where id = $1",
                body.brief_id,
            )
            if b is None or b["owner_id"] != user.id:
                raise HTTPException(404, "Brief not found")
            title = body.title or b["title"]
            brief_doc = dict(b["document"] or {})
            raw_request = b["original_text"]
            readiness = int(b["readiness_score"])
        else:
            title = body.title or "Untitled ticket"
            brief_doc = body.brief.model_dump(mode="json")  # type: ignore[union-attr]
            raw_request = ""
            readiness = int(body.readiness_score or 0)

        brief_doc["deliverables"] = clean_deliverables(
            list(brief_doc.get("items") or []), list(brief_doc.get("deliverables") or [])
        )

        row = await conn.fetchrow(
            f"""insert into tickets (owner_id, brief_id, title, raw_request, brief, readiness_score, skills, budget_min, budget_max, deadline)
                values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10) returning {TICKET_COLS}""",
            user.id, body.brief_id, title, raw_request, brief_doc, readiness, body.skills,
            body.budget_min, body.budget_max, body.deadline,
        )
        if body.publish:
            # Verify email + cap are enforced before opening
            from app.core.auth import require_verified_user
            await require_verified_user(user)
            await _enforce_open_ticket_cap(conn, user.id)
            row = await conn.fetchrow(
                f"update tickets set status = 'open', published_at = now() where id = $1 returning {TICKET_COLS}",
                row["id"],
            )
            if body.brief_id is not None:
                await conn.execute("update briefs set status = 'published' where id = $1", body.brief_id)
            await enqueue_job(conn, "compute_ticket_embedding", {"ticket_id": str(row["id"])}, dedupe_key=f"ticket_embedding:{row['id']}")

    return TicketOut.model_validate(_enrich_ticket_row(row))


async def _visible_ticket(ticket_id: UUID, user_id: UUID) -> asyncpg.Record:
    """Non-members lose read access to tickets once status != 'open'."""
    row = await db.fetchrow(
        f"""select t.id, t.owner_id, t.brief_id, t.title, t.brief, t.readiness_score, t.skills, t.budget_min,
                   t.budget_max, t.deadline, t.status, t.assigned_freelancer_id, t.agreed_price,
                   t.published_at, t.created_at, t.updated_at,
                   p.full_name as client_name,
                   (select s.id from servers s where s.ticket_id = t.id and s.status <> 'archived' limit 1) as server_id,
                   (select count(*) from proposals pr where pr.ticket_id = t.id)::int as proposal_count,
                   (select role from profiles prf where prf.id = $2) as caller_role
              from tickets t
              left join profiles p on p.id = t.owner_id
             where t.id = $1""",
        ticket_id, user_id,
    )
    visible = row is not None and (
        row["owner_id"] == user_id
        or row["status"] == "open"
        or row["assigned_freelancer_id"] == user_id
        or row["caller_role"] == "admin"
    )
    if not visible:
        raise HTTPException(404, "Ticket not found")
    return row


async def get_ticket(ticket_id: UUID, user_id: UUID) -> TicketOut:
    row = await _visible_ticket(ticket_id, user_id)
    data = _enrich_ticket_row(row)
    if data["owner_id"] != user_id and data.get("caller_role") != "admin":
        data["proposal_count"] = None
    my_prop_row = await db.fetchrow(
        """select p.id, p.ticket_id, p.freelancer_id, p.price, p.timeline_days, p.note, p.assumptions,
                  p.status, p.created_at, p.decided_at,
                  coalesce(nullif(btrim(fp.display_name), ''), pr.full_name) as freelancer_name
             from proposals p
             join freelancer_profiles fp on fp.user_id = p.freelancer_id
             left join profiles pr on pr.id = p.freelancer_id
            where p.ticket_id = $1 and p.freelancer_id = $2""",
        ticket_id, user_id,
    )
    if my_prop_row:
        data["my_proposal"] = ProposalOut.model_validate(dict(my_prop_row))
    return TicketOut.model_validate(data)


def _flatten_skills(skills: Iterable[str] | None) -> list[str] | None:
    if not skills:
        return None
    out = [p.strip().lower() for chunk in skills for p in chunk.split(",") if p.strip()]
    return out or None


async def list_open_tickets(
    skills: Iterable[str] | None,
    budget_min: Any,
    budget_max: Any,
    limit: int,
    offset: int,
    q: str | None = None,
) -> TicketListResponse:
    """Open tickets whose skills overlap `skills`, budget overlaps, and text matches `q`."""
    q_like = f"%{q.strip()}%" if q and q.strip() else None
    rows = await db.fetch(
        """select t.id, t.owner_id, t.brief_id, t.title, coalesce(t.brief ->> 'summary', '') as summary,
                  t.brief, t.readiness_score, t.skills, t.budget_min, t.budget_max, t.deadline,
                  t.status, t.published_at, t.created_at, p.full_name as client_name,
                  (select s.id from servers s where s.ticket_id = t.id and s.status <> 'archived' limit 1) as server_id,
                  (select count(*) from proposals pr where pr.ticket_id = t.id)::int as proposal_count,
                  count(*) over ()::int as total
             from tickets t
             left join profiles p on p.id = t.owner_id
            where t.status = 'open'
              and ($1::text[] is null or t.skills && $1::text[])
              and ($2::numeric is null or t.budget_max >= $2)
              and ($3::numeric is null or t.budget_min <= $3)
              and ($6::text is null or t.title ilike $6 or coalesce(t.brief ->> 'summary', '') ilike $6)
            order by t.published_at desc nulls last, t.created_at desc
            limit $4 offset $5""",
        _flatten_skills(skills), budget_min, budget_max, limit, offset, q_like,
    )
    items = [TicketSummary.model_validate(_enrich_ticket_row(r, include_brief=False)) for r in rows]
    return TicketListResponse(items=items, total=rows[0]["total"] if rows else 0, limit=limit, offset=offset)


async def list_my_tickets(user_id: UUID, status: TicketStatus | None, limit: int, offset: int) -> TicketListResponse:
    rows = await db.fetch(
        """select t.id, t.owner_id, t.brief_id, t.title, coalesce(t.brief ->> 'summary', '') as summary,
                  t.brief, t.readiness_score, t.skills, t.budget_min, t.budget_max, t.deadline,
                  t.status, t.published_at, t.created_at, p.full_name as client_name,
                  (select s.id from servers s where s.ticket_id = t.id and s.status <> 'archived' limit 1) as server_id,
                  (select count(*) from proposals pr where pr.ticket_id = t.id)::int as proposal_count,
                  pcp.id as pcp_id, pcp.ticket_id as pcp_ticket_id, pcp.freelancer_id as pcp_freelancer_id,
                  pcp.freelancer_name as pcp_freelancer_name, pcp.price as pcp_price,
                  pcp.timeline_days as pcp_timeline_days, pcp.status as pcp_status,
                  pcp.confirmation_expires_at as pcp_confirmation_expires_at,
                  count(*) over ()::int as total
             from tickets t
             left join profiles p on p.id = t.owner_id
             left join lateral (
                 select pr.id, pr.ticket_id, pr.freelancer_id, fp_prof.full_name as freelancer_name,
                        pr.price, pr.timeline_days, pr.status, pr.confirmation_expires_at
                   from proposals pr
                   left join profiles fp_prof on fp_prof.id = pr.freelancer_id
                  where pr.ticket_id = t.id
                    and t.status = 'open'
                    and pr.status = 'accepted_pending_confirmation'
                    and (pr.confirmation_expires_at is null or pr.confirmation_expires_at > now())
                  order by pr.decided_at desc nulls last, pr.created_at desc, pr.id desc
                  limit 1
             ) pcp on true
            where t.owner_id = $1 and ($2::text is null or t.status = $2)
            order by t.created_at desc limit $3 offset $4""",
        user_id, status.value if status else None, limit, offset,
    )
    items = []
    for r in rows:
        enriched = _enrich_ticket_row(r, include_brief=False)
        if r.get("pcp_id") is not None:
            enriched["pending_confirmation_proposal"] = {
                "id": r["pcp_id"],
                "ticket_id": r["pcp_ticket_id"],
                "freelancer_id": r["pcp_freelancer_id"],
                "freelancer_name": r["pcp_freelancer_name"],
                "price": r["pcp_price"],
                "timeline_days": r["pcp_timeline_days"],
                "status": r["pcp_status"],
                "confirmation_expires_at": r["pcp_confirmation_expires_at"],
            }
        items.append(TicketSummary.model_validate(enriched))
    return TicketListResponse(items=items, total=rows[0]["total"] if rows else 0, limit=limit, offset=offset)


async def publish_ticket(ticket_id: UUID, user_id: UUID) -> TicketOut:
    """draft -> open (verified owner only, max 5 open tickets) + enqueue embedding job."""
    async with db.transaction() as conn:
        t = await conn.fetchrow("select id, owner_id, brief_id, status from tickets where id = $1 for update", ticket_id)
        if t is None or t["owner_id"] != user_id:
            raise HTTPException(404 if t is None else 403, "Ticket not found" if t is None else "Only the ticket owner can publish it")
        assert_transition(t["status"], S.OPEN)
        await _enforce_open_ticket_cap(conn, user_id)
        row = await conn.fetchrow(
            f"update tickets set status = 'open', published_at = now() where id = $1 and status = 'draft' returning {TICKET_COLS}",
            ticket_id,
        )
        if row is None:
            raise HTTPException(409, "Ticket state changed concurrently")
        if t["brief_id"] is not None:
            await conn.execute("update briefs set status = 'published' where id = $1", t["brief_id"])
        await enqueue_job(conn, "compute_ticket_embedding", {"ticket_id": str(ticket_id)}, dedupe_key=f"ticket_embedding:{ticket_id}")
    return TicketOut.model_validate(_enrich_ticket_row(row))


async def transition_ticket(ticket_id: UUID, user_id: UUID, target: TicketStatus, reason: str | None = None) -> TicketOut:
    async with db.transaction() as conn:
        t = await conn.fetchrow(f"select {TICKET_COLS} from tickets where id = $1 for update", ticket_id)
        if t is None:
            raise HTTPException(404, "Ticket not found")
        role = OWNER if t["owner_id"] == user_id else FREELANCER if t["assigned_freelancer_id"] == user_id else None
        if role is None:
            raise HTTPException(404, "Ticket not found")
        current = TicketStatus(t["status"])
        assert_transition(current, target)
        allowed_roles = MANUAL_TRANSITION_ROLES.get((current, target))
        if allowed_roles is None:
            raise HTTPException(400, f"{current.value} -> {target.value} is managed by the system (publish / accept / withdraw / milestones)")
        if role not in allowed_roles:
            raise HTTPException(403, f"Only the {' or '.join(sorted(allowed_roles))} can move a ticket {current.value} -> {target.value}")

        row = await apply_transition(conn, ticket_id, current, target)
        if target is S.CANCELLED:
            await conn.execute("update tickets set cancelled_by = $2 where id = $1", ticket_id, role)
            await conn.execute(
                "update proposals set status = 'rejected', decided_at = now() where ticket_id = $1 and status = 'pending'",
                ticket_id,
            )
            await conn.execute(
                "update servers set status = 'archived', archived_at = now() where ticket_id = $1 and status <> 'archived'",
                ticket_id,
            )
            if t["assigned_freelancer_id"]:
                await conn.execute("select recompute_freelancer_stats($1)", t["assigned_freelancer_id"])
        elif target is S.DISPUTED:
            note = (reason or "").strip() or "Dispute raised via ticket transition"
            if len(note) < 5:
                note = f"Dispute raised: {note}"
            sid = await conn.fetchval("select id from servers where ticket_id = $1 and status <> 'archived' limit 1", ticket_id)
            await conn.execute(
                """insert into disputes (ticket_id, server_id, raised_by, reason)
                   values ($1, $2, $3, $4) on conflict do nothing""",
                ticket_id, sid, user_id, note,
            )
            if sid:
                await conn.execute("update servers set status = 'disputed' where id = $1", sid)
    return TicketOut.model_validate(_enrich_ticket_row(row))


async def get_matches(ticket_id: UUID, user_id: UUID, limit: int = 10) -> TicketMatchesResponse:
    ticket = await get_ticket(ticket_id, user_id)
    if ticket.owner_id != user_id:
        raise HTTPException(403, "Only the ticket owner can view matches")
    res = await search_service.rank_for_ticket(ticket_id, limit=limit, exclude_user_id=user_id)
    return TicketMatchesResponse(
        ticket=ticket, matches=res.results, candidates_considered=res.candidates_considered,
        hard_match_count=res.hard_match_count, fallback_used=res.fallback_used,
    )


async def invite_freelancer(ticket_id: UUID, owner_id: UUID, freelancer_id: UUID) -> None:
    t = await db.fetchrow("select owner_id, status from tickets where id = $1", ticket_id)
    if t is None:
        raise HTTPException(404, "Ticket not found")
    if t["owner_id"] != owner_id:
        raise HTTPException(403, "Only the ticket owner can invite freelancers")
    if t["status"] != "open":
        raise HTTPException(409, "Invites are only allowed on open tickets")
    if await db.fetchval("select 1 from freelancer_profiles where user_id = $1", freelancer_id) is None:
        raise HTTPException(404, "Freelancer not found")
    await db.execute(
        "insert into ticket_invites (ticket_id, freelancer_id, invited_by) values ($1, $2, $3) on conflict do nothing",
        ticket_id, freelancer_id, owner_id,
    )


# =============================================================================== AI Proposal Copilot & proposals
async def draft_proposal(ticket_id: UUID, user_id: UUID) -> ProposalDraftResponse:
    """AI Proposal Copilot: quotes ONLY Confirmed items and lists TBC items as explicit assumptions."""
    row = await _visible_ticket(ticket_id, user_id)
    if row["owner_id"] == user_id:
        raise HTTPException(400, "You cannot draft a proposal for your own ticket")
    if row["status"] != "open":
        raise HTTPException(409, "Ticket is not open for proposals")
    fp = await db.fetchrow("select headline, skills from freelancer_profiles where user_id = $1", user_id)
    draft = await get_ai_client().draft_proposal(
        dict(row["brief"] or {}),
        title=row["title"],
        budget_min=float(row["budget_min"]),
        budget_max=float(row["budget_max"]),
        freelancer_headline=fp["headline"] if fp else "",
        freelancer_skills=list(fp["skills"]) if fp else [],
    )
    return ProposalDraftResponse.model_validate(draft)


async def submit_proposal(ticket_id: UUID, user_id: UUID, body: ProposalCreate) -> ProposalOut:
    async with db.transaction() as conn:
        t = await conn.fetchrow("select id, owner_id, status from tickets where id = $1 for share", ticket_id)
        if t is None:
            raise HTTPException(404, "Ticket not found")
        if t["owner_id"] == user_id:
            raise HTTPException(400, "You cannot submit a proposal to your own ticket")
        if t["status"] != "open":
            raise HTTPException(409, "Ticket is not open for proposals")
        if await conn.fetchval("select 1 from freelancer_profiles where user_id = $1", user_id) is None:
            raise HTTPException(403, "Create a freelancer profile before submitting proposals")

        recent = await conn.fetchval(
            "select count(*) from proposals where freelancer_id = $1 and created_at >= now() - interval '24 hours'",
            user_id,
        )
        if recent >= MAX_PROPOSALS_PER_DAY_PER_FREELANCER:
            raise HTTPException(
                429,
                f"Daily proposal limit reached ({MAX_PROPOSALS_PER_DAY_PER_FREELANCER}/day). Try again tomorrow.",
            )

        try:
            row = await conn.fetchrow(
                """insert into proposals (ticket_id, freelancer_id, price, timeline_days, note, assumptions)
                   values ($1, $2, $3, $4, $5, $6::jsonb)
                   returning id, ticket_id, freelancer_id, price, timeline_days, note, assumptions, status, created_at, decided_at""",
                ticket_id, user_id, body.price, body.timeline_days, body.note.strip(), list(body.assumptions),
            )
        except asyncpg.UniqueViolationError:
            raise HTTPException(409, "You have already submitted a proposal for this ticket") from None
        await conn.execute("insert into freelancer_stats (user_id) values ($1) on conflict do nothing", user_id)
        await conn.execute("update freelancer_profiles set last_active_at = now() where user_id = $1", user_id)
    return ProposalOut.model_validate(dict(row))


async def list_proposals(ticket_id: UUID, user_id: UUID) -> list[ProposalOut]:
    t = await db.fetchrow("select owner_id from tickets where id = $1", ticket_id)
    if t is None:
        raise HTTPException(404, "Ticket not found")
    is_owner = t["owner_id"] == user_id
    rows = await db.fetch(
        """select p.id, p.ticket_id, p.freelancer_id, p.price, p.timeline_days, p.note, p.assumptions,
                  p.status, p.created_at, p.decided_at,
                  coalesce(nullif(btrim(fp.display_name), ''), pr.full_name) as freelancer_name,
                  fp.headline as freelancer_headline, fp.skills as freelancer_skills,
                  coalesce(fs.review_count, 0) as review_count,
                  (case when coalesce(fs.review_count, 0) = 0 then null else fs.rating_sum / fs.review_count end)::float8 as rating_avg,
                  ((coalesce(fs.completed_count, 0) + 1.0) / (coalesce(fs.accepted_count, 0) + 2.0))::float8 as completion_rate
             from proposals p
             join freelancer_profiles fp on fp.user_id = p.freelancer_id
             left join profiles pr on pr.id = p.freelancer_id
             left join freelancer_stats fs on fs.user_id = p.freelancer_id
            where p.ticket_id = $1 and ($2 or p.freelancer_id = $3)
            order by p.created_at""",
        ticket_id, is_owner, user_id,
    )
    return [ProposalOut.model_validate(dict(r)) for r in rows]


async def accept_proposal(proposal_id: UUID, user_id: UUID) -> AcceptProposalResponse:
    result = await db.fetchval("select accept_proposal($1, $2)", proposal_id, user_id)
    return AcceptProposalResponse.model_validate(result)


async def confirm_proposal(proposal_id: UUID, user_id: UUID) -> AcceptProposalResponse:
    result = await db.fetchval("select confirm_proposal($1, $2)", proposal_id, user_id)
    return AcceptProposalResponse.model_validate(result)


async def decline_proposal(proposal_id: UUID, user_id: UUID) -> DeclineProposalResponse:
    result = await db.fetchval("select decline_proposal($1, $2)", proposal_id, user_id)
    return DeclineProposalResponse.model_validate(result)


async def withdraw_proposal(proposal_id: UUID, user_id: UUID) -> WithdrawProposalResponse:
    """Freelancer withdraws a pending proposal OR withdraws from an `assigned` ticket (`assigned -> open`, archiving server)."""
    async with db.transaction() as conn:
        prop = await conn.fetchrow("select * from proposals where id = $1 for update", proposal_id)
        if prop is None or prop["freelancer_id"] != user_id:
            raise HTTPException(404 if prop is None else 403, "Proposal not found" if prop is None else "Only the proposing freelancer can withdraw")
        t = await conn.fetchrow(f"select {TICKET_COLS} from tickets where id = $1 for update", prop["ticket_id"])
        if t is None:
            raise HTTPException(404, "Ticket not found")

        if prop["status"] == "pending":
            await conn.execute("update proposals set status = 'withdrawn', decided_at = now() where id = $1", proposal_id)
            return WithdrawProposalResponse(proposal_id=proposal_id, ticket_id=t["id"], ticket_status=TicketStatus(t["status"]))

        if prop["status"] == "accepted" and t["status"] == S.ASSIGNED.value and t["assigned_freelancer_id"] == user_id:
            await conn.execute("update proposals set status = 'withdrawn', decided_at = now() where id = $1", proposal_id)
            await apply_transition(conn, t["id"], S.ASSIGNED, S.OPEN)
            await conn.execute(
                "update tickets set assigned_freelancer_id = null, agreed_price = null, assigned_at = null where id = $1",
                t["id"],
            )
            archived_sid = await conn.fetchval(
                "update servers set status = 'archived', archived_at = now() where ticket_id = $1 and status <> 'archived' returning id",
                t["id"],
            )
            if archived_sid:
                await conn.execute(
                    """insert into messages (channel_id, server_id, kind, content)
                       select id, $1, 'system', 'Freelancer withdrew before work started. Server archived and ticket reopened.'
                         from channels where server_id = $1 and kind = 'general' limit 1""",
                    archived_sid,
                )
            await conn.execute("select recompute_freelancer_stats($1)", user_id)
            return WithdrawProposalResponse(
                proposal_id=proposal_id, ticket_id=t["id"], ticket_status=S.OPEN, archived_server_id=archived_sid
            )

        raise HTTPException(409, f"Cannot withdraw proposal (proposal='{prop['status']}', ticket='{t['status']}')")


# =============================================================================== disputes & admin resolution
async def raise_dispute(ticket_id: UUID, user_id: UUID, body: DisputeCreateRequest) -> DisputeOut:
    async with db.transaction() as conn:
        t = await conn.fetchrow(f"select {TICKET_COLS} from tickets where id = $1 for update", ticket_id)
        if t is None:
            raise HTTPException(404, "Ticket not found")
        if user_id not in (t["owner_id"], t["assigned_freelancer_id"]):
            raise HTTPException(404, "Ticket not found")
        current = TicketStatus(t["status"])
        assert_transition(current, S.DISPUTED)
        await apply_transition(conn, ticket_id, current, S.DISPUTED)
        sid = await conn.fetchval("select id from servers where ticket_id = $1 and status <> 'archived' limit 1", ticket_id)
        if sid:
            await conn.execute("update servers set status = 'disputed' where id = $1", sid)
            await conn.execute(
                """insert into messages (channel_id, server_id, kind, content)
                   select id, $1, 'system', $2 from channels where server_id = $1 and kind = 'general' limit 1""",
                sid, f"Dispute raised: {body.reason.strip()}",
            )
        row = await conn.fetchrow(
            """insert into disputes (ticket_id, server_id, raised_by, reason)
               values ($1, $2, $3, $4)
               returning id, ticket_id, server_id, raised_by, reason, status, resolution, resolution_note, resolved_by, resolved_at, created_at""",
            ticket_id, sid, user_id, body.reason.strip(),
        )
    d = dict(row)
    d["ticket_title"] = t["title"]
    return DisputeOut.model_validate(d)


async def list_disputes(status_filter: str | None = None):
    """Admin queue: project disputes plus general reports (see app.modules.reports.service)."""
    from app.modules.reports.service import list_all_disputes  # local import: reports only reads this module's tables

    return await list_all_disputes(status_filter)


async def resolve_dispute(dispute_id: UUID, admin_id: UUID, body: AdminDisputeResolveRequest) -> DisputeOut:
    target_map = {
        "resume": (S.IN_PROGRESS, "active"),
        "complete": (S.COMPLETED, "completed"),
        "cancel": (S.CANCELLED, "archived"),
    }
    target_ticket, target_server = target_map[body.resolution]
    async with db.transaction() as conn:
        d = await conn.fetchrow("select * from disputes where id = $1 for update", dispute_id)
        if d is None:
            raise HTTPException(404, "Dispute not found")
        if d["status"] != "open":
            raise HTTPException(409, "Dispute is already resolved")
        t = await conn.fetchrow(f"select {TICKET_COLS} from tickets where id = $1 for update", d["ticket_id"])
        if t is None:
            raise HTTPException(404, "Ticket not found")
        if t["status"] != S.DISPUTED.value:
            raise HTTPException(409, f"Ticket is '{t['status']}', not 'disputed'")

        await apply_transition(conn, t["id"], S.DISPUTED, target_ticket)
        if target_ticket is S.COMPLETED:
            await conn.execute("update tickets set completed_at = coalesce(completed_at, now()) where id = $1", t["id"])
        elif target_ticket is S.CANCELLED:
            await conn.execute("update tickets set cancelled_by = 'admin' where id = $1", t["id"])

        if d["server_id"]:
            await conn.execute(
                "update servers set status = $2, archived_at = case when $2 = 'archived' then now() else archived_at end where id = $1",
                d["server_id"], target_server,
            )
            await conn.execute(
                """insert into messages (channel_id, server_id, kind, content)
                   select id, $1, 'system', $2 from channels where server_id = $1 and kind = 'general' limit 1""",
                d["server_id"], f"Admin resolved dispute ({body.resolution}): {body.note or 'No extra note'}",
            )

        if t["assigned_freelancer_id"]:
            await conn.execute("select recompute_freelancer_stats($1)", t["assigned_freelancer_id"])

        updated = await conn.fetchrow(
            """update disputes
                  set status = 'resolved', resolution = $2, resolution_note = $3, resolved_by = $4, resolved_at = now()
                where id = $1
                returning id, ticket_id, server_id, raised_by, reason, status, resolution, resolution_note, resolved_by, resolved_at, created_at""",
            dispute_id, body.resolution, body.note.strip(), admin_id,
        )
    out = dict(updated)
    out["ticket_title"] = t["title"]
    return DisputeOut.model_validate(out)
