"""General dispute reports ("Report Dispute") + the combined admin dispute queue.

A general report lives in `public.general_disputes` and never touches tickets, servers, milestones or accounts.
Project disputes (`public.disputes`) keep their own workflow in `app.modules.tickets`; this module only *reads* them
so the admin queue can show both kinds in one consistent shape.
"""
from __future__ import annotations

import re
from typing import Any
from uuid import UUID

from fastapi import HTTPException

from app.core.db import db
from app.modules.reports.schemas import (
    AdminDisputeItem, PersonOption, ProjectOption, ReportCreate, ReportOut, ReportReview,
)

MAX_PEOPLE = 10
OPPOSITE_ROLE = {"client": "freelancer", "freelancer": "client"}


def _name(p: str, fp: str, u: str) -> str:
    """Display name with honest fallbacks (freelancer display name -> full name -> email local part)."""
    return (
        f"coalesce(nullif(btrim({fp}.display_name), ''), nullif(btrim({p}.full_name), ''), "
        f"nullif(split_part({u}.email, '@', 1), ''), 'Unnamed user')"
    )


def mask_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return None
    local, _, domain = email.partition("@")
    return f"{local[:1]}***@{domain}"


def like_pattern(q: str) -> str:
    escaped = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


async def reporter_role(user_id: UUID) -> str:
    """Role of the signed-in user from `profiles` (never from JWT metadata). Guests and admins can't file reports."""
    row = await db.fetchrow("select role, is_guest from public.profiles where id = $1", user_id)
    if row is None or row["is_guest"]:
        raise HTTPException(403, "Sign up for a client or freelancer account to report a dispute")
    if row["role"] not in OPPOSITE_ROLE:
        raise HTTPException(403, "Only clients and freelancers can report a dispute")
    return row["role"]


# ------------------------------------------------------------------------------------------ pickers
async def search_people(user_id: UUID, q: str | None) -> list[PersonOption]:
    """Registered users of the OPPOSITE role, matched on name or email (email is shown masked)."""
    role = await reporter_role(user_id)
    target = OPPOSITE_ROLE[role]
    q = (q or "").strip()
    pattern = like_pattern(q) if q else None
    rows = await db.fetch(
        f"""select p.id, p.role, {_name('p', 'fp', 'u')} as name, u.email
              from public.profiles p
              join auth.users u on u.id = p.id
              left join public.freelancer_profiles fp on fp.user_id = p.id
             where p.role = $1 and not p.is_guest and p.id <> $2
               and ($3::text is null
                    or p.full_name ilike $3 or fp.display_name ilike $3 or u.email ilike $3)
             order by (lower({_name('p', 'fp', 'u')}) = lower($4)) desc, name
             limit {MAX_PEOPLE}""",
        target, user_id, pattern, q,
    )
    return [PersonOption(id=r["id"], name=r["name"], role=r["role"], email_hint=mask_email(r["email"])) for r in rows]


async def list_projects(user_id: UUID, with_user: UUID | None = None) -> list[ProjectOption]:
    """Tickets the caller owns (client) or is assigned to / works on (freelancer); optionally only those shared with `with_user`."""
    role = await reporter_role(user_id)
    rows = await db.fetch(
        f"""select t.id, t.title, t.status,
                   cp.id as counterpart_id,
                   case when cp.id is null then null else {_name('cp', 'cfp', 'cu')} end as counterpart_name
              from public.tickets t
              left join lateral (select s.freelancer_id, s.owner_id from public.servers s
                                  where s.ticket_id = t.id and s.status <> 'archived' limit 1) srv on true
              left join public.profiles cp on cp.id = case when $2 = 'client'
                    then coalesce(srv.freelancer_id, t.assigned_freelancer_id) else t.owner_id end
              left join public.freelancer_profiles cfp on cfp.user_id = cp.id
              left join auth.users cu on cu.id = cp.id
             where (($2 = 'client' and t.owner_id = $1)
                 or ($2 = 'freelancer' and (t.assigned_freelancer_id = $1 or srv.freelancer_id = $1)))
               and ($3::uuid is null or cp.id = $3)
             order by t.created_at desc
             limit 200""",
        user_id, role, with_user,
    )
    return [ProjectOption(**dict(r)) for r in rows]


# ------------------------------------------------------------------------------------------ submit / own list
async def create_report(user_id: UUID, body: ReportCreate) -> ReportOut:
    role = await reporter_role(user_id)
    reported_role: str | None = None
    if body.target_type == "user":
        if body.reported_user_id == user_id:
            raise HTTPException(400, "You can't report yourself")
        reported_role = await db.fetchval(
            "select role from public.profiles where id = $1 and not is_guest", body.reported_user_id
        )
        if reported_role is None:
            raise HTTPException(404, "The person you selected could not be found")
        if reported_role != OPPOSITE_ROLE[role]:
            raise HTTPException(400, f"You can only report a {OPPOSITE_ROLE[role]} here")
    if body.ticket_id is not None:
        allowed = {p.id: p for p in await list_projects(user_id, body.reported_user_id if body.target_type == "user" else None)}
        if body.ticket_id not in allowed:
            raise HTTPException(
                400,
                "That project isn't one of yours" + (" that involves the person you're reporting" if body.target_type == "user" else ""),
            )
    row = await db.fetchrow(
        """insert into public.general_disputes
                  (reporter_id, reporter_role, reported_target, reported_user_id, reported_user_role, ticket_id, reason)
           values ($1, $2, $3, $4, $5, $6, $7)
           returning id""",
        user_id, role, body.target_type, body.reported_user_id, reported_role, body.ticket_id, body.reason,
    )
    return await get_own_report(user_id, row["id"])


_OWN_SELECT = f"""select g.id, g.reported_target, g.reported_user_id, g.reported_user_role as reported_role,
                         case when g.reported_target = 'admin' then 'BriefReady admin team'
                              else {_name('rp', 'rfp', 'ru')} end as reported_name,
                         g.ticket_id, t.title as ticket_title, g.reason, g.status, g.created_at
                    from public.general_disputes g
                    left join public.tickets t on t.id = g.ticket_id
                    left join public.profiles rp on rp.id = g.reported_user_id
                    left join public.freelancer_profiles rfp on rfp.user_id = rp.id
                    left join auth.users ru on ru.id = rp.id"""


async def get_own_report(user_id: UUID, report_id: UUID) -> ReportOut:
    row = await db.fetchrow(f"{_OWN_SELECT} where g.id = $1 and g.reporter_id = $2", report_id, user_id)
    if row is None:
        raise HTTPException(404, "Report not found")
    return ReportOut.model_validate(dict(row))


async def list_own_reports(user_id: UUID) -> list[ReportOut]:
    rows = await db.fetch(f"{_OWN_SELECT} where g.reporter_id = $1 order by g.created_at desc limit 100", user_id)
    return [ReportOut.model_validate(dict(r)) for r in rows]


# ------------------------------------------------------------------------------------------ admin queue
# 'open' tab = still needs attention; 'resolved' tab = finished (resolved or dismissed).
_STATUS_GROUPS = {"open": ("open", "under_review"), "resolved": ("resolved", "dismissed")}


async def list_all_disputes(status_filter: str | None = None) -> list[AdminDisputeItem]:
    """Project disputes + general reports, newest first, in one shape (the original `DisputeOut` fields plus names)."""
    statuses = list(_STATUS_GROUPS.get(status_filter, (status_filter,))) if status_filter else None
    project_rows, general_rows = await _fetch_both(statuses)
    items = [AdminDisputeItem.model_validate({**dict(r), "kind": "project"}) for r in project_rows]
    items += [AdminDisputeItem.model_validate({**dict(r), "kind": "general"}) for r in general_rows]
    items.sort(key=lambda i: i.created_at, reverse=True)
    return items


async def _fetch_both(statuses: list[str] | None) -> tuple[list[Any], list[Any]]:
    project = await db.fetch(
        f"""select d.id, d.ticket_id, d.server_id, t.title as ticket_title, d.raised_by, d.reason, d.status,
                   d.resolution, d.resolution_note, d.resolved_by, d.resolved_at, d.created_at,
                   {_name('rep', 'repf', 'repu')} as reporter_name, rep.role as reporter_role,
                   'user' as reported_target, other.id as reported_user_id,
                   case when other.id is null then null else {_name('other', 'otherf', 'otheru')} end as reported_name,
                   other.role as reported_role
              from public.disputes d
              join public.tickets t on t.id = d.ticket_id
              left join public.profiles rep on rep.id = d.raised_by
              left join public.freelancer_profiles repf on repf.user_id = rep.id
              left join auth.users repu on repu.id = rep.id
              left join public.profiles other
                     on other.id = case when d.raised_by = t.owner_id then t.assigned_freelancer_id else t.owner_id end
              left join public.freelancer_profiles otherf on otherf.user_id = other.id
              left join auth.users otheru on otheru.id = other.id
             where ($1::text[] is null or d.status = any($1))
             order by d.created_at desc""",
        statuses,
    )
    general = await db.fetch(
        f"""select g.id, g.ticket_id, null::uuid as server_id, t.title as ticket_title, g.reporter_id as raised_by,
                   g.reason, g.status, null as resolution, null as resolution_note, g.resolved_by, g.resolved_at,
                   g.created_at, {_name('rep', 'repf', 'repu')} as reporter_name, g.reporter_role,
                   g.reported_target, g.reported_user_id,
                   case when g.reported_target = 'admin' then 'BriefReady admin team'
                        when rp.id is null then 'Deleted user'
                        else {_name('rp', 'rfp', 'ru')} end as reported_name,
                   g.reported_user_role as reported_role, g.admin_notes
              from public.general_disputes g
              left join public.tickets t on t.id = g.ticket_id
              left join public.profiles rep on rep.id = g.reporter_id
              left join public.freelancer_profiles repf on repf.user_id = rep.id
              left join auth.users repu on repu.id = rep.id
              left join public.profiles rp on rp.id = g.reported_user_id
              left join public.freelancer_profiles rfp on rfp.user_id = rp.id
              left join auth.users ru on ru.id = rp.id
             where ($1::text[] is null or g.status = any($1))
             order by g.created_at desc""",
        statuses,
    )
    return project, general


async def review_report(report_id: UUID, admin_id: UUID, body: ReportReview) -> AdminDisputeItem:
    """Admin: mark under review / resolve / dismiss a general report and keep internal notes.

    Resolved and dismissed are final (their status can't change again; notes stay editable). Nothing outside
    `general_disputes` is modified.
    """
    async with db.transaction() as conn:
        row = await conn.fetchrow("select status from public.general_disputes where id = $1 for update", report_id)
        if row is None:
            raise HTTPException(404, "Report not found")
        current = row["status"]
        new_status = body.status or current
        if new_status != current and current in ("resolved", "dismissed"):
            raise HTTPException(409, f"This report is already {current}")
        if new_status == "open":
            new_status = current
        finishing = new_status in ("resolved", "dismissed") and current not in ("resolved", "dismissed")
        await conn.execute(
            """update public.general_disputes
                  set status = $2,
                      admin_notes = case when $3::text is null then admin_notes else nullif(btrim($3), '') end,
                      resolved_by = case when $4 then $5 else resolved_by end,
                      resolved_at = case when $4 then now() else resolved_at end
                where id = $1""",
            report_id, new_status, body.admin_notes, finishing, admin_id,
        )
    for item in await list_all_disputes():
        if item.id == report_id and item.kind == "general":
            return item
    raise HTTPException(404, "Report not found")
