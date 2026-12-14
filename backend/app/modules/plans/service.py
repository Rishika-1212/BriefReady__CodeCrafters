"""Freelancer workflow: my jobs, project plan (generate -> edit -> send -> client decision), build assets.

Additive module: it only reads existing tables and writes to `project_plans`, `milestones` (on plan acceptance),
`channels` (lazy #progress) and `messages`.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

import asyncpg
from fastapi import HTTPException

from app.core.ai_client import get_ai_client
from app.core.db import db
from app.modules.plans import planner
from app.modules.plans.schemas import PlanRespondRequest, PlanSaveRequest
from app.modules.servers.service import require_member
from app.modules.tickets.schemas import ProposalOut, TicketStatus, TicketSummary
from app.modules.tickets.service import _enrich_ticket_row, apply_transition

logger = logging.getLogger(__name__)
MIN_NOTE_CHARS = 20
LOCKED = ("pending_client", "accepted")
_PLAN_COLS = ("id, server_id, version, status, summary, months, cost, final_cost, baseline, plan_note, cost_note, "
              "client_feedback, assets, created_at, updated_at, submitted_at, decided_at")


# ----------------------------------------------------------------------------- helpers
def _plan_out(r: asyncpg.Record) -> dict[str, Any]:
    d = dict(r)
    d["final_cost"] = float(d["final_cost"]) if isinstance(d["final_cost"], Decimal) else d["final_cost"]
    for k in ("created_at", "updated_at", "submitted_at", "decided_at"):
        d[k] = d[k].isoformat() if d.get(k) else None
    d["id"], d["server_id"] = str(d["id"]), str(d["server_id"])
    return d


async def _server_ctx(conn: Any, server_id: UUID, user_id: UUID) -> asyncpg.Record:
    await require_member(conn, server_id, user_id)
    srv = await conn.fetchrow(
        """select s.id, s.name, s.owner_id, s.freelancer_id, s.brief, s.ticket_id, s.status,
                  t.status as ticket_status
             from servers s join tickets t on t.id = s.ticket_id where s.id = $1""",
        server_id,
    )
    if srv is None:
        raise HTTPException(404, "Server not found")
    return srv


# A project is "active" for plan changes and collaborator invites only while the server is active and the ticket is
# still being worked on. Completed, archived, disputed (and cancelled) projects are frozen: no plan, price or team edits.
ACTIVE_TICKET_STATUSES = ("assigned", "in_progress", "delivered")
MAX_COLLABORATORS = 3


def _require_active_project(srv: asyncpg.Record) -> None:
    if srv["status"] != "active":
        raise HTTPException(409, f"This project is {srv['status']}, so its plan and team can no longer be changed")
    if srv["ticket_status"] not in ACTIVE_TICKET_STATUSES:
        raise HTTPException(409, "This project is no longer in progress, so its plan and team can no longer be changed")


def _need_freelancer(srv: asyncpg.Record, user_id: UUID) -> None:
    if srv["freelancer_id"] != user_id:
        raise HTTPException(403, "Only the freelancer on this project can do this")


async def ensure_progress_channel(conn: Any, server_id: UUID) -> UUID:
    """Returns the #progress channel id, creating it (right after #general) on servers that predate it."""
    cid = await conn.fetchval("select id from channels where server_id = $1 and kind = 'progress' limit 1", server_id)
    if cid is not None:
        return cid
    await conn.fetchval("select id from servers where id = $1 for update", server_id)
    cid = await conn.fetchval("select id from channels where server_id = $1 and kind = 'progress' limit 1", server_id)
    if cid is not None:
        return cid
    for name in ("progress", "project-progress"):
        try:
            return await conn.fetchval(
                """insert into channels (server_id, name, kind, position)
                   values ($1, $2, 'progress', (select coalesce(min(position), 1) from channels where server_id = $1 and kind = 'general') + 1)
                   returning id""",
                server_id, name,
            )
        except asyncpg.UniqueViolationError:
            continue
    raise HTTPException(409, "Could not create the progress channel")


async def _post_progress(conn: Any, server_id: UUID, content: str, plan_version: int) -> None:
    cid = await ensure_progress_channel(conn, server_id)
    await conn.execute(
        "insert into messages (channel_id, server_id, kind, content, metadata) values ($1, $2, 'system', $3, $4::jsonb)",
        cid, server_id, content[:19000], {"plan_version": plan_version},
    )


async def ensure_channels(server_id: UUID, user_id: UUID) -> None:
    async with db.transaction() as conn:
        await require_member(conn, server_id, user_id)
        await ensure_progress_channel(conn, server_id)


# ----------------------------------------------------------------------------- my jobs
async def list_my_jobs(user_id: UUID) -> list[dict[str, Any]]:
    rows = await db.fetch(
        """select p.id as p_id, p.ticket_id, p.freelancer_id, p.price, p.timeline_days, p.note, p.assumptions,
                  p.status as p_status, p.created_at as p_created, p.decided_at,
                  coalesce(nullif(btrim(fp.display_name), ''), me.full_name) as freelancer_name,
                  t.id, t.owner_id, t.brief_id, t.title, coalesce(t.brief ->> 'summary', '') as summary, t.brief,
                  t.readiness_score, t.skills, t.budget_min, t.budget_max, t.deadline, t.status, t.published_at,
                  t.created_at, owner.full_name as client_name,
                  (select s.id from servers s where s.ticket_id = t.id and s.status <> 'archived' limit 1) as server_id,
                  (select count(*) from proposals x where x.ticket_id = t.id and x.status <> 'withdrawn')::int as applicants
             from proposals p
             join tickets t on t.id = p.ticket_id
             left join profiles owner on owner.id = t.owner_id
             left join profiles me on me.id = p.freelancer_id
             left join freelancer_profiles fp on fp.user_id = p.freelancer_id
            where p.freelancer_id = $1 and p.status <> 'withdrawn'
            order by p.created_at desc limit 200""",
        user_id,
    )
    jobs: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        ticket = TicketSummary.model_validate(_enrich_ticket_row({**d, "proposal_count": d["applicants"]}, include_brief=False))
        proposal = ProposalOut.model_validate({
            "id": d["p_id"], "ticket_id": d["ticket_id"], "freelancer_id": d["freelancer_id"], "price": d["price"],
            "timeline_days": d["timeline_days"], "note": d["note"], "assumptions": d["assumptions"] or [],
            "status": d["p_status"], "created_at": d["p_created"], "decided_at": d["decided_at"],
            "freelancer_name": d["freelancer_name"],
        })
        accepted = d["p_status"] == "accepted"
        jobs.append({
            "ticket": ticket.model_dump(mode="json"),
            "proposal": proposal.model_dump(mode="json"),
            "server_id": str(d["server_id"]) if accepted and d["server_id"] else None,
            "other_applicants": max(0, d["applicants"] - 1),
        })
    return jobs


# ----------------------------------------------------------------------------- plan reads
async def get_plan(server_id: UUID, user_id: UUID) -> dict[str, Any] | None:
    async with db.transaction() as conn:
        srv = await _server_ctx(conn, server_id, user_id)
        row = await conn.fetchrow(f"select {_PLAN_COLS} from project_plans where server_id = $1", server_id)
        if row is None:
            return None
        if srv["owner_id"] == user_id and row["status"] == "draft":
            return None  # the client never sees the freelancer's drafts
        return _plan_out(row)


# ----------------------------------------------------------------------------- generate / edit / send
async def generate_plan(server_id: UUID, user_id: UUID) -> dict[str, Any]:
    async with db.transaction() as conn:
        srv = await _server_ctx(conn, server_id, user_id)
        _need_freelancer(srv, user_id)
        _require_active_project(srv)
        existing = await conn.fetchrow("select status, version from project_plans where server_id = $1 for update", server_id)
        if existing and existing["status"] in LOCKED:
            raise HTTPException(409, "This plan is already with the client or accepted and can no longer be regenerated")
        days = await conn.fetchval("select timeline_days from proposals where ticket_id = $1 and status = 'accepted'", srv["ticket_id"])
        brief = dict(srv["brief"] or {})
        gen = planner.generate_plan(brief, timeline_days=days)
        summary = planner.build_summary(brief, srv["name"])
        baseline = {"months": planner.baseline_of(gen["months"]), "total_cost": gen["cost"]["total"]}
        row = await conn.fetchrow(
            f"""insert into project_plans (server_id, version, status, summary, months, cost, final_cost, baseline, created_by)
                values ($1, 1, 'draft', $2::jsonb, $3::jsonb, $4::jsonb, $5, $6::jsonb, $7)
                on conflict (server_id) do update set
                  version = project_plans.version + 1, status = 'draft', summary = excluded.summary, months = excluded.months,
                  cost = excluded.cost, final_cost = excluded.final_cost, baseline = excluded.baseline,
                  plan_note = '', cost_note = '', client_feedback = null, assets = null, submitted_at = null, decided_at = null
                returning {_PLAN_COLS}""",
            server_id, summary, gen["months"], gen["cost"], Decimal(gen["cost"]["total"]), baseline, user_id,
        )
        await ensure_progress_channel(conn, server_id)
    return _plan_out(row)


async def _apply_edit(conn: Any, srv: asyncpg.Record, user_id: UUID, body: PlanSaveRequest, *, strict: bool) -> asyncpg.Record:
    _need_freelancer(srv, user_id)
    _require_active_project(srv)
    plan = await conn.fetchrow(f"select {_PLAN_COLS} from project_plans where server_id = $1 for update", srv["id"])
    if plan is None:
        raise HTTPException(409, "Generate the plan first")
    if plan["status"] in LOCKED:
        raise HTTPException(409, "The plan is with the client or accepted, so it is locked")
    months = planner.polish_months(planner.normalize_months([m.model_dump(mode="json") for m in body.months]))
    cost = planner.estimate_cost(months, planner.unresolved_count(plan["summary"]))
    final = body.final_cost if body.final_cost is not None else Decimal(cost["total"])
    plan_note = planner.polish_text(body.plan_note, sentence=True)
    cost_note = planner.polish_text(body.cost_note, sentence=True)
    if strict:
        if planner.plan_differs(months, plan["baseline"]) and len(plan_note) < MIN_NOTE_CHARS:
            raise HTTPException(422, f"You changed the plan: explain your approach (at least {MIN_NOTE_CHARS} characters)")
        if round(final) != round(cost["total"]) and len(cost_note) < MIN_NOTE_CHARS:
            raise HTTPException(422, f"Your price differs from the estimate: explain why (at least {MIN_NOTE_CHARS} characters)")
    return await conn.fetchrow(
        f"""update project_plans set months = $2::jsonb, cost = $3::jsonb, final_cost = $4, plan_note = $5, cost_note = $6,
                   status = 'draft' where server_id = $1 returning {_PLAN_COLS}""",
        srv["id"], months, cost, final, plan_note, cost_note,
    )


async def save_plan(server_id: UUID, user_id: UUID, body: PlanSaveRequest) -> dict[str, Any]:
    async with db.transaction() as conn:
        srv = await _server_ctx(conn, server_id, user_id)
        return _plan_out(await _apply_edit(conn, srv, user_id, body, strict=False))


async def submit_plan(server_id: UUID, user_id: UUID, body: PlanSaveRequest) -> dict[str, Any]:
    async with db.transaction() as conn:
        srv = await _server_ctx(conn, server_id, user_id)
        await _apply_edit(conn, srv, user_id, body, strict=True)
        row = await conn.fetchrow(
            f"""update project_plans set status = 'pending_client', submitted_at = now(), client_feedback = null
                 where server_id = $1 returning {_PLAN_COLS}""",
            server_id,
        )
        who = await conn.fetchval("select coalesce(full_name, 'The freelancer') from profiles where id = $1", user_id)
        lines = [
            f"{who} sent plan v{row['version']} for approval: {len(row['months'])} month(s), Rs {int(row['final_cost']):,}.",
            f"Approach: {row['plan_note']}" if row["plan_note"] else "",
            f"Pricing: {row['cost_note']}" if row["cost_note"] else "",
        ]
        await _post_progress(conn, server_id, "\n".join(x for x in lines if x), row["version"])
    return _plan_out(row)


# ----------------------------------------------------------------------------- client decision
async def _apply_plan_to_milestones(conn: Any, server_id: UUID, user_id: UUID, months: list[dict[str, Any]]) -> None:
    existing = await conn.fetch("select id, brief_item_id, title from milestones where server_id = $1", server_id)
    by_item = {r["brief_item_id"]: r["id"] for r in existing if r["brief_item_id"]}
    by_title = {r["title"].strip().lower(): r["id"] for r in existing}
    for m in months:
        for ms in m.get("milestones", []):
            due = date.fromisoformat(str(ms["due_date"]))
            mid = (by_item.get(ms.get("deliverable_id")) if ms.get("deliverable_id") else None) or by_title.get(str(ms["title"]).strip().lower())
            if mid is not None:
                await conn.execute("update milestones set due_date = $2 where id = $1", mid, due)
            else:
                await conn.execute(
                    """insert into milestones (server_id, title, due_date, position, created_by)
                       values ($1, left($2, 200), $3, (select coalesce(max(position), 0) + 1 from milestones where server_id = $1), $4)""",
                    server_id, str(ms["title"]), due, user_id,
                )


async def respond_to_plan(server_id: UUID, user_id: UUID, body: PlanRespondRequest) -> dict[str, Any]:
    async with db.transaction() as conn:
        srv = await _server_ctx(conn, server_id, user_id)
        if srv["owner_id"] != user_id:
            raise HTTPException(403, "Only the client can respond to the plan")
        _require_active_project(srv)
        ticket = await conn.fetchrow("select id, status from tickets where id = $1 for update", srv["ticket_id"])
        plan = await conn.fetchrow(f"select {_PLAN_COLS} from project_plans where server_id = $1 for update", server_id)
        if plan is None or plan["status"] != "pending_client":
            raise HTTPException(409, "There is no plan waiting for a decision")
        feedback = body.feedback.strip()
        if body.action == "request_changes":
            if len(feedback) < 5:
                raise HTTPException(422, "Tell the freelancer what to change")
            row = await conn.fetchrow(
                f"update project_plans set status = 'changes_requested', client_feedback = $2, decided_at = now() where server_id = $1 returning {_PLAN_COLS}",
                server_id, feedback,
            )
            await _post_progress(conn, server_id, f"Client asked for changes to plan v{row['version']}: {feedback}", row["version"])
            return _plan_out(row)

        row = await conn.fetchrow(
            f"update project_plans set status = 'accepted', client_feedback = $2, decided_at = now() where server_id = $1 returning {_PLAN_COLS}",
            server_id, feedback or None,
        )
        price = Decimal(str(row["final_cost"]))
        await conn.execute("update servers set agreed_price = $2 where id = $1", server_id, price)
        await conn.execute("update tickets set agreed_price = $2 where id = $1", srv["ticket_id"], price)
        await _apply_plan_to_milestones(conn, server_id, user_id, row["months"])
        if ticket["status"] == TicketStatus.ASSIGNED.value:
            await apply_transition(conn, ticket["id"], ticket["status"], TicketStatus.IN_PROGRESS)
        roadmap = "\n".join(
            f"Month {m['month']} ({m['start_date']} to {m['end_date']}): "
            + (", ".join(f"{x['title']} by {x['due_date']}" for x in m["milestones"]) or m["title"])
            for m in row["months"]
        )
        await _post_progress(
            conn, server_id,
            f"Client accepted plan v{row['version']} at Rs {int(price):,}. Milestones are now tracked here.\n{roadmap}", row["version"],
        )
        return _plan_out(row)


# ----------------------------------------------------------------------------- build assets
async def _accepted_plan(conn: Any, server_id: UUID, user_id: UUID) -> tuple[asyncpg.Record, asyncpg.Record]:
    srv = await _server_ctx(conn, server_id, user_id)
    _need_freelancer(srv, user_id)
    plan = await conn.fetchrow(f"select {_PLAN_COLS} from project_plans where server_id = $1 for update", server_id)
    if plan is None or plan["status"] != "accepted":
        raise HTTPException(409, "Diagrams and the build prompt unlock once the client accepts the plan")
    return srv, plan


async def generate_assets(server_id: UUID, user_id: UUID) -> dict[str, Any]:
    async with db.transaction() as conn:
        srv, plan = await _accepted_plan(conn, server_id, user_id)
        old = (plan["assets"] or {}).get("prompt") or {}
        keep = old.get("text") if old.get("improved") else None
        assets = planner.build_assets(dict(srv["brief"] or {}), srv["name"], plan["months"], keep)
        if keep:
            assets["prompt"] = old
        await conn.execute("update project_plans set assets = $2::jsonb where server_id = $1", server_id, assets)
    return assets


async def _ai_improve(text: str, base: str) -> dict[str, Any] | None:
    """Best effort: use the Gemini engine when it is the active one. Any failure falls back to the local improver."""
    try:
        gen = getattr(get_ai_client(), "_generate_json", None)
    except Exception:  # noqa: BLE001 - AI is optional here
        return None
    if not callable(gen):
        return None
    system = (
        "You improve prompts that a freelancer will give to an AI coding assistant. Fix spelling and grammar, keep the author's "
        "intent, and make it specific and structured (role, goal, requirements, constraints, output format). Never invent "
        'requirements that are not in the prompt or the project context. Return JSON: {"text": string, "changes": [string]}.'
    )
    try:
        res = await asyncio.wait_for(gen(system, f"PROMPT:\n{text}\n\nPROJECT CONTEXT:\n{base}"), timeout=25)
    except Exception as exc:  # noqa: BLE001 - enrichment only
        logger.info("AI prompt improvement unavailable, using local improver: %s", exc)
        return None
    if isinstance(res, dict) and isinstance(res.get("text"), str) and len(res["text"].strip()) >= 10:
        changes = [str(c) for c in res.get("changes", []) if isinstance(c, str)][:8] or ["Rewritten for clarity and structure"]
        return {"text": res["text"].strip(), "changes": changes}
    return None


async def improve_prompt(server_id: UUID, user_id: UUID, text: str) -> dict[str, Any]:
    async with db.transaction() as conn:
        srv, plan = await _accepted_plan(conn, server_id, user_id)
        brief = dict(srv["brief"] or {})
        base = planner.build_prompt(brief, srv["name"], plan["months"])
        res = await _ai_improve(text, base) or planner.improve_prompt(text, base)
        prompt = {"text": res["text"], "improved": True, "changes": res["changes"], "original": text}
        assets = dict(plan["assets"] or planner.build_assets(brief, srv["name"], plan["months"]))
        assets["prompt"] = prompt
        await conn.execute("update project_plans set assets = $2::jsonb where server_id = $1", server_id, assets)
    return prompt


# ----------------------------------------------------------------------------- collaborators
async def add_collaborator(server_id: UUID, user_id: UUID, freelancer_id: UUID) -> dict[str, str]:
    """Client invites another freelancer into the project server so they can collaborate."""
    async with db.transaction() as conn:
        srv = await _server_ctx(conn, server_id, user_id)
        if srv["owner_id"] != user_id:
            raise HTTPException(403, "Only the client can add collaborators")
        _require_active_project(srv)
        if freelancer_id in (srv["owner_id"], srv["freelancer_id"]):
            raise HTTPException(409, "That person is already the client or the freelancer on this project")
        # Eligibility / consent: only a real freelancer account that has switched on "available for work" (the opt-in that
        # makes them discoverable to clients) can be invited. Admins and clients never qualify.
        candidate = await conn.fetchrow(
            """select p.full_name, fp.available
                 from profiles p join freelancer_profiles fp on fp.user_id = p.id
                where p.id = $1 and p.role = 'freelancer'""",
            freelancer_id,
        )
        if candidate is None:
            raise HTTPException(404, "Freelancer not found")
        if not candidate["available"]:
            raise HTTPException(409, "That freelancer is not available for new work, so they cannot be added")
        await conn.fetchval("select id from servers where id = $1 for update", server_id)  # serialises the cap check below
        if await conn.fetchval("select 1 from memberships where server_id = $1 and user_id = $2", server_id, freelancer_id):
            raise HTTPException(409, "That freelancer is already on this project")
        members = await conn.fetchval("select count(*) from memberships where server_id = $1", server_id)
        if members - 2 >= MAX_COLLABORATORS:  # client + main freelancer are not collaborators
            raise HTTPException(409, f"A project can have at most {MAX_COLLABORATORS} collaborators")
        await conn.execute(
            "insert into memberships (server_id, user_id, role) values ($1, $2, 'member')",
            server_id, freelancer_id,
        )
        # Notification: everyone already on the project (including the main freelancer) sees who joined and who added them.
        general = await conn.fetchval("select id from channels where server_id = $1 and kind = 'general' order by position limit 1", server_id)
        if general is not None:
            who = await conn.fetchval("select coalesce(full_name, 'The client') from profiles where id = $1", user_id)
            await conn.execute(
                "insert into messages (channel_id, server_id, kind, content, metadata) values ($1, $2, 'system', $3, $4::jsonb)",
                general, server_id,
                f"{who} added {candidate['full_name'] or 'a freelancer'} to this project as a collaborator.",
                {"collaborator_id": str(freelancer_id), "added_by": str(user_id)},
            )
    return {"server_id": str(server_id), "user_id": str(freelancer_id), "role": "member"}
