"""Admin platform directory (read-only) plus permanent account deletion.

Sources of truth (no new tables):
* `profiles.role`                   who is a client / freelancer (guests excluded from listings)
* `auth.users.email`                contact email (only the email column is ever selected)
* `freelancer_profiles`             freelancer-specific profile data
* `freelancer_stats`                review aggregates maintained by `recompute_freelancer_stats`
* `tickets.owner_id`                tickets posted by a client
* `proposals`                       bids; never treated as accepted projects
* `servers` (owner_id, freelancer_id) accepted client-freelancer project relationships
* `disputes`                        disputes raised on a client's tickets

Every section is one set-based query, so list pages and detail views use a fixed number of
round trips regardless of the number of rows (no N+1).
"""
from __future__ import annotations

import asyncio
from typing import Any
from uuid import UUID

from fastapi import HTTPException

from app.core.db import db
from app.modules.warnings.service import list_for_user as list_user_warnings
from app.modules.admin.schemas import (
    ClientDetail, ClientStats, ClientSummary, ClientTicket, Collaborator, DisputeRef, FreelancerDetail,
    FreelancerProject, FreelancerProposal, FreelancerStats, FreelancerSummary, Page, PastProject, UserReportRef,
)

DETAIL_TICKET_LIMIT = 200
DETAIL_PROPOSAL_LIMIT = 100
DETAIL_PAST_PROJECT_LIMIT = 50


def _name(p: str, fp: str | None, u: str) -> str:
    """Display-name SQL with honest fallbacks (freelancer display name → full name → email local part)."""
    parts = [f"nullif(btrim({fp}.display_name), '')"] if fp else []
    parts += [f"nullif(btrim({p}.full_name), '')", f"nullif(split_part({u}.email, '@', 1), '')", "'Unnamed user'"]
    return f"coalesce({', '.join(parts)})"


def search_pattern(q: str | None) -> str | None:
    """ILIKE pattern for a user search string, with LIKE wildcards escaped."""
    q = (q or "").strip()
    if not q:
        return None
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _offset(page: int, page_size: int) -> int:
    return (page - 1) * page_size


async def _total_if_empty(rows: list[Any], count_sql: str, *args: Any) -> int:
    if rows:
        return int(rows[0]["total"])
    return int(await db.fetchval(count_sql, *args) or 0)


# =============================================================================== dispute history (shared)
# A project (ticket) is "involved" for user `u` when they own it, are/were its freelancer, or have a server on it
# (archived servers count, so a freelancer who was replaced after a dispute still sees it). Each project is counted ONCE
# no matter how many dispute rows it has. "Active" = an open dispute exists or the ticket/server is currently 'disputed'.
def _involves(u: str) -> str:
    return (f"(t.owner_id = {u} or t.assigned_freelancer_id = {u} or exists (select 1 from public.servers sv "
            f"where sv.ticket_id = t.id and (sv.owner_id = {u} or sv.freelancer_id = {u})))")


_EVER_DISPUTED = ("(exists (select 1 from public.disputes dd where dd.ticket_id = t.id) or t.status = 'disputed' "
                  "or exists (select 1 from public.servers sd where sd.ticket_id = t.id and sd.status = 'disputed'))")
_DISPUTE_ACTIVE = ("(exists (select 1 from public.disputes da where da.ticket_id = t.id and da.status = 'open') "
                   "or t.status = 'disputed' or exists (select 1 from public.servers sa where sa.ticket_id = t.id and sa.status = 'disputed'))")


def dispute_stats_sql(u: str) -> str:
    """One row: projects_disputed (distinct), disputes_open, disputes_resolved, plus general-report counts."""
    return f"""select count(*) as projects_disputed,
                      count(*) filter (where x.active) as disputes_open,
                      count(*) filter (where not x.active) as disputes_resolved,
                      (select count(*) from public.general_disputes where reported_user_id = {u}) as reports_received,
                      (select count(*) from public.general_disputes where reporter_id = {u}) as reports_submitted
                 from (select t.id, {_DISPUTE_ACTIVE} as active
                         from public.tickets t
                        where {_involves(u)} and {_EVER_DISPUTED}) x"""


# Latest relevant dispute of a ticket (an open one first), with how many dispute records the ticket has.
_PROJECT_DISPUTE_LATERAL = """
  left join lateral (
    select d.id, d.status, d.reason, d.resolution, d.created_at, count(*) over () as total
      from public.disputes d where d.ticket_id = t.id
     order by (d.status = 'open') desc, d.created_at desc limit 1) dsp on true"""
_PROJECT_DISPUTE_COLS = """
  dsp.id as dispute_id, dsp.status as dispute_status, dsp.reason as dispute_reason, dsp.resolution as dispute_resolution,
  dsp.created_at as dispute_raised_at, coalesce(dsp.total, 0) as disputes_total"""


def _is_disputed(server_alias: str) -> str:
    # coalesce: a missing server/dispute row must read as "not disputed", never NULL
    return f"(t.status = 'disputed' or coalesce({server_alias}.status = 'disputed', false) or coalesce(dsp.status = 'open', false))"


async def _dispute_history(user_id: UUID) -> tuple[list[Any], list[Any]]:
    """Every project dispute involving the user (raised by them or against them) + general reports to/from them."""
    disputes, reports = await asyncio.gather(
        db.fetch(
            f"""select d.id, d.ticket_id, t.title as ticket_title, d.status, d.resolution, d.reason, d.created_at,
                       d.resolved_at, d.raised_by, {_name('rp', 'rfp', 'ru')} as raised_by_name, rp.role as raised_by_role,
                       case when d.raised_by = $1 then 'raised_by_user' else 'against_user' end as direction,
                       case when op.id is null then null else {_name('op', 'ofp', 'ou')} end as other_party_name
                  from public.disputes d
                  join public.tickets t on t.id = d.ticket_id
                  left join public.servers ds on ds.id = d.server_id
                  left join public.profiles rp on rp.id = d.raised_by
                  left join public.freelancer_profiles rfp on rfp.user_id = rp.id
                  left join auth.users ru on ru.id = rp.id
                  left join public.profiles op
                         on op.id = case when t.owner_id = $1 then coalesce(ds.freelancer_id, t.assigned_freelancer_id)
                                         else t.owner_id end
                  left join public.freelancer_profiles ofp on ofp.user_id = op.id
                  left join auth.users ou on ou.id = op.id
                 where {_involves('$1')} or d.raised_by = $1
                 order by (d.status = 'open') desc, d.created_at desc""",
            user_id,
        ),
        db.fetch(
            f"""select g.id, case when g.reported_user_id = $1 then 'received' else 'submitted' end as direction,
                       case when g.reported_target = 'admin' then 'Report to the admin team' else 'Report about a user' end as category,
                       g.status, g.reason, g.created_at,
                       {_name('rep', 'repf', 'repu')} as reporter_name, g.reporter_role,
                       case when g.reported_target = 'admin' then 'BriefReady admin team'
                            when rp.id is null then 'Deleted user' else {_name('rp', 'rfp', 'ru')} end as reported_name,
                       g.reported_user_role as reported_role, g.ticket_id, t.title as ticket_title
                  from public.general_disputes g
                  left join public.tickets t on t.id = g.ticket_id
                  left join public.profiles rep on rep.id = g.reporter_id
                  left join public.freelancer_profiles repf on repf.user_id = rep.id
                  left join auth.users repu on repu.id = rep.id
                  left join public.profiles rp on rp.id = g.reported_user_id
                  left join public.freelancer_profiles rfp on rfp.user_id = rp.id
                  left join auth.users ru on ru.id = rp.id
                 where g.reporter_id = $1 or g.reported_user_id = $1
                 order by g.created_at desc
                 limit 100""",
            user_id,
        ),
    )
    return disputes, reports


# =============================================================================== clients
_CLIENT_BASE = f"""
  select p.id, {_name('p', None, 'u')} as name, u.email, p.avatar_url, p.created_at
    from public.profiles p
    join auth.users u on u.id = p.id
   where p.role = 'client' and not p.is_guest
"""
_CLIENT_FILTER = "($1::text is null or b.name ilike $1 escape '\\' or b.email ilike $1 escape '\\')"


async def list_clients(q: str | None, page: int, page_size: int) -> Page[ClientSummary]:
    pattern = search_pattern(q)
    rows = await db.fetch(
        f"""with base as ({_CLIENT_BASE}),
                page as (
                  select b.*, count(*) over () as total
                    from base b
                   where {_CLIENT_FILTER}
                   order by b.created_at desc, b.id
                   limit $2 offset $3)
            select pg.*,
                   coalesce(t.tickets_posted, 0)      as tickets_posted,
                   coalesce(s.projects_total, 0)      as projects_total,
                   coalesce(s.projects_completed, 0)  as projects_completed,
                   coalesce(s.projects_active, 0)     as projects_active,
                   coalesce(d.disputes_count, 0)      as disputes_count
              from page pg
              left join lateral (
                select count(*) filter (where status <> 'draft') as tickets_posted
                  from public.tickets where owner_id = pg.id) t on true
              left join lateral (
                select count(*) as projects_total,
                       count(*) filter (where status = 'completed') as projects_completed,
                       count(*) filter (where status = 'active')    as projects_active
                  from public.servers where owner_id = pg.id) s on true
              left join lateral (
                select count(*) as disputes_count
                  from public.tickets t
                 where t.owner_id = pg.id and {_EVER_DISPUTED}) d on true
             order by pg.created_at desc, pg.id""",
        pattern, page_size, _offset(page, page_size),
    )
    total = await _total_if_empty(
        rows, f"with base as ({_CLIENT_BASE}) select count(*) from base b where {_CLIENT_FILTER}", pattern
    )
    return Page[ClientSummary](
        items=[ClientSummary.model_validate(dict(r)) for r in rows], total=total, page=page, page_size=page_size
    )


async def get_client(client_id: UUID) -> ClientDetail:
    # All sections run concurrently (one round trip); the profile row decides 404 afterwards.
    profile, tickets, stats, freelancers, dstats, history = await asyncio.gather(
        db.fetchrow(
            f"""select p.id, {_name('p', None, 'u')} as name, u.email, p.avatar_url, p.created_at
                  from public.profiles p join auth.users u on u.id = p.id
                 where p.id = $1 and p.role = 'client'""",
            client_id,
        ),
        db.fetch(
            f"""select t.id, t.title, t.status, t.created_at, t.published_at, t.completed_at,
                       t.budget_min, t.budget_max, coalesce(s.agreed_price, t.agreed_price) as agreed_price,
                       coalesce(pc.n, 0) as proposals_count,
                       s.id as server_id, s.status as server_status,
                       fprof.id as freelancer_id,
                       case when fprof.id is null then null else {_name('fprof', 'ffp', 'fu')} end as freelancer_name,
                       {_is_disputed('s')} as is_disputed, {_PROJECT_DISPUTE_COLS}
                  from public.tickets t
                  left join lateral (
                    select ss.id, ss.status, ss.agreed_price, ss.freelancer_id
                      from public.servers ss where ss.ticket_id = t.id
                     order by (ss.status = 'archived'), ss.created_at desc limit 1) s on true
                  left join lateral (select count(*) as n from public.proposals pr where pr.ticket_id = t.id) pc on true
                  {_PROJECT_DISPUTE_LATERAL}
                  left join public.profiles fprof on fprof.id = coalesce(s.freelancer_id, t.assigned_freelancer_id)
                  left join public.freelancer_profiles ffp on ffp.user_id = fprof.id
                  left join auth.users fu on fu.id = fprof.id
                 where t.owner_id = $1
                 order by {_is_disputed('s')} desc, t.created_at desc
                 limit {DETAIL_TICKET_LIMIT}""",
            client_id,
        ),
        db.fetchrow(
            """select (select count(*) from public.tickets where owner_id = $1)                               as tickets_total,
                      (select count(*) from public.tickets where owner_id = $1 and status <> 'draft')         as tickets_posted,
                      (select count(*) from public.tickets where owner_id = $1 and status = 'draft')          as tickets_draft,
                      (select count(*) from public.tickets where owner_id = $1 and status = 'open')           as tickets_open,
                      (select count(*) from public.tickets where owner_id = $1 and status = 'cancelled')      as tickets_cancelled,
                      (select count(*) from public.servers where owner_id = $1)                               as projects_total,
                      (select count(*) from public.servers where owner_id = $1 and status = 'active')         as projects_active,
                      (select count(*) from public.servers where owner_id = $1 and status = 'completed')      as projects_completed""",
            client_id,
        ),
        db.fetch(
            f"""select s.freelancer_id as id, {_name('p', 'fp', 'u')} as name, p.avatar_url,
                       count(*) as projects_count,
                       count(*) filter (where s.status = 'completed') as completed_count,
                       max(s.created_at) as last_project_at
                  from public.servers s
                  join public.profiles p on p.id = s.freelancer_id
                  left join public.freelancer_profiles fp on fp.user_id = p.id
                  left join auth.users u on u.id = p.id
                 where s.owner_id = $1
                 group by s.freelancer_id, p.full_name, p.avatar_url, fp.display_name, u.email
                 order by max(s.created_at) desc""",
            client_id,
        ),
        db.fetchrow(dispute_stats_sql("$1"), client_id),
        _dispute_history(client_id),
    )
    if profile is None:
        raise HTTPException(404, "Client not found")
    disputes, reports = history
    merged = {**dict(stats or {}), **dict(dstats or {}), "disputes_count": (dstats or {}).get("projects_disputed", 0)}
    return ClientDetail(
        **dict(profile),
        stats=ClientStats.model_validate(merged),
        tickets=[ClientTicket.model_validate({**dict(r), "client_name": profile["name"]}) for r in tickets],
        freelancers=[Collaborator.model_validate(dict(r)) for r in freelancers],
        disputes=[DisputeRef.model_validate(dict(r)) for r in disputes],
        reports=[UserReportRef.model_validate(dict(r)) for r in reports],
        warnings=await list_user_warnings(client_id),
    )


# =============================================================================== freelancers
_FREELANCER_BASE = f"""
  select p.id, {_name('p', 'fp', 'u')} as name, u.email, p.avatar_url, p.created_at,
         nullif(btrim(fp.headline), '') as headline, coalesce(fp.skills, '{{}}'::text[]) as skills,
         case when coalesce(fs.review_count, 0) > 0 then (fs.rating_sum::float8 / fs.review_count) end as rating,
         coalesce(fs.review_count, 0) as review_count
    from public.profiles p
    join auth.users u on u.id = p.id
    left join public.freelancer_profiles fp on fp.user_id = p.id
    left join public.freelancer_stats fs on fs.user_id = p.id
   where p.role = 'freelancer' and not p.is_guest
"""
_FREELANCER_FILTER = "($1::text is null or b.name ilike $1 escape '\\' or b.email ilike $1 escape '\\')"


async def list_freelancers(q: str | None, page: int, page_size: int) -> Page[FreelancerSummary]:
    pattern = search_pattern(q)
    rows = await db.fetch(
        f"""with base as ({_FREELANCER_BASE}),
                page as (
                  select b.*, count(*) over () as total
                    from base b
                   where {_FREELANCER_FILTER}
                   order by b.created_at desc, b.id
                   limit $2 offset $3)
            select pg.*,
                   coalesce(pr.proposals_count, 0)    as proposals_count,
                   coalesce(s.projects_completed, 0)  as projects_completed,
                   coalesce(s.projects_active, 0)     as projects_active
              from page pg
              left join lateral (
                select count(*) as proposals_count from public.proposals where freelancer_id = pg.id) pr on true
              left join lateral (
                select count(*) filter (where status = 'completed') as projects_completed,
                       count(*) filter (where status = 'active')    as projects_active
                  from public.servers where freelancer_id = pg.id) s on true
             order by pg.created_at desc, pg.id""",
        pattern, page_size, _offset(page, page_size),
    )
    total = await _total_if_empty(
        rows, f"with base as ({_FREELANCER_BASE}) select count(*) from base b where {_FREELANCER_FILTER}", pattern
    )
    return Page[FreelancerSummary](
        items=[FreelancerSummary.model_validate(dict(r)) for r in rows], total=total, page=page, page_size=page_size
    )


async def get_freelancer(freelancer_id: UUID) -> FreelancerDetail:
    profile, projects, proposals, stats, clients, past, dstats, history = await asyncio.gather(
        db.fetchrow(
            f"""select p.id, {_name('p', 'fp', 'u')} as name, u.email, p.avatar_url, p.created_at,
                       (fp.user_id is not null) as has_freelancer_profile,
                       nullif(btrim(fp.headline), '') as headline, nullif(btrim(fp.bio), '') as bio,
                       coalesce(fp.skills, '{{}}'::text[]) as skills, nullif(btrim(fp.location), '') as location,
                       fp.availability, fp.portfolio_url, fp.github_url,
                       fp.min_project_budget, fp.max_project_budget, fp.last_active_at
                  from public.profiles p
                  join auth.users u on u.id = p.id
                  left join public.freelancer_profiles fp on fp.user_id = p.id
                 where p.id = $1 and p.role = 'freelancer'""",
            freelancer_id,
        ),
        db.fetch(
            f"""select s.id as server_id, s.ticket_id, t.title, s.status as server_status, t.status as ticket_status,
                       s.agreed_price, s.owner_id as client_id, {_name('cp', None, 'cu')} as client_name,
                       s.created_at, t.completed_at,
                       {_is_disputed('s')} as is_disputed, {_PROJECT_DISPUTE_COLS}
                  from public.servers s
                  join public.tickets t on t.id = s.ticket_id
                  join public.profiles cp on cp.id = s.owner_id
                  left join auth.users cu on cu.id = cp.id
                  {_PROJECT_DISPUTE_LATERAL}
                 where s.freelancer_id = $1
                 order by {_is_disputed('s')} desc, s.created_at desc""",
            freelancer_id,
        ),
        db.fetch(
            f"""select pr.id, pr.ticket_id, t.title as ticket_title, t.status as ticket_status,
                       {_name('cp', None, 'cu')} as client_name,
                       pr.price, pr.timeline_days, pr.status, pr.created_at
                  from public.proposals pr
                  join public.tickets t on t.id = pr.ticket_id
                  join public.profiles cp on cp.id = t.owner_id
                  left join auth.users cu on cu.id = cp.id
                 where pr.freelancer_id = $1
                 order by pr.created_at desc
                 limit {DETAIL_PROPOSAL_LIMIT}""",
            freelancer_id,
        ),
        db.fetchrow(
            """select (select count(*) from public.proposals where freelancer_id = $1)                           as proposals_total,
                      (select count(*) from public.proposals where freelancer_id = $1 and status = 'pending')    as proposals_pending,
                      (select count(*) from public.proposals where freelancer_id = $1 and status = 'accepted')   as proposals_accepted,
                      (select count(*) from public.proposals where freelancer_id = $1 and status = 'rejected')   as proposals_rejected,
                      (select count(*) from public.proposals where freelancer_id = $1 and status = 'withdrawn')  as proposals_withdrawn,
                      (select count(*) from public.servers where freelancer_id = $1)                             as projects_total,
                      (select count(*) from public.servers where freelancer_id = $1 and status = 'active')       as projects_active,
                      (select count(*) from public.servers where freelancer_id = $1 and status = 'completed')    as projects_completed,
                      (select case when review_count > 0 then rating_sum::float8 / review_count end
                         from public.freelancer_stats where user_id = $1)                                       as rating,
                      coalesce((select review_count from public.freelancer_stats where user_id = $1), 0)        as review_count""",
            freelancer_id,
        ),
        db.fetch(
            f"""select s.owner_id as id, {_name('p', None, 'u')} as name, p.avatar_url,
                       count(*) as projects_count,
                       count(*) filter (where s.status = 'completed') as completed_count,
                       max(s.created_at) as last_project_at
                  from public.servers s
                  join public.profiles p on p.id = s.owner_id
                  left join auth.users u on u.id = p.id
                 where s.freelancer_id = $1
                 group by s.owner_id, p.full_name, p.avatar_url, u.email
                 order by max(s.created_at) desc""",
            freelancer_id,
        ),
        db.fetch(
            f"""select id, title, brief_summary, completed_at
                  from public.past_projects where freelancer_id = $1
                 order by completed_at desc nulls last
                 limit {DETAIL_PAST_PROJECT_LIMIT}""",
            freelancer_id,
        ),
        db.fetchrow(dispute_stats_sql("$1"), freelancer_id),
        _dispute_history(freelancer_id),
    )
    if profile is None:
        raise HTTPException(404, "Freelancer not found")
    disputes, reports = history
    return FreelancerDetail(
        **dict(profile),
        stats=FreelancerStats.model_validate({**dict(stats or {}), **dict(dstats or {})}),
        projects=[FreelancerProject.model_validate({**dict(r), "freelancer_id": profile["id"], "freelancer_name": profile["name"]}) for r in projects],
        proposals=[FreelancerProposal.model_validate(dict(r)) for r in proposals],
        clients=[Collaborator.model_validate(dict(r)) for r in clients],
        past_projects=[PastProject.model_validate(dict(r)) for r in past],
        disputes=[DisputeRef.model_validate(dict(r)) for r in disputes],
        reports=[UserReportRef.model_validate(dict(r)) for r in reports],
        warnings=await list_user_warnings(freelancer_id),
    )


# ----------------------------------------------------------------------------------------
# Account deletion
# ----------------------------------------------------------------------------------------
async def delete_user(admin_id: UUID, user_id: UUID) -> dict[str, Any]:
    """Permanently delete a client/freelancer account and the data that cannot outlive it.

    * Refused for yourself and for other admins, and while the user has in-flight work (an active/disputed project or
      a ticket that is assigned / in progress / delivered / disputed), so a counterparty is never left mid-project.
    * Everything runs in ONE transaction: if any step fails nothing is deleted.
    * `servers`/`tickets` reference profiles with ON DELETE RESTRICT, so the user's finished projects and tickets are
      removed first (their channels, messages, milestones, reviews, proposals and disputes cascade). Nullable audit
      columns (`created_by`, `assigned_freelancer_id`, `resolved_by`) are cleared; disputes the user raised are removed.
    * The final `delete from auth.users` cascades to profiles, freelancer data, proposals, memberships and reviews.
    Uploaded files of deleted projects become unreferenced; the worker's orphan sweep removes them.
    """
    if user_id == admin_id:
        raise HTTPException(400, "You can't delete your own account")
    async with db.transaction() as conn:
        row = await conn.fetchrow(
            """select p.role, u.email from public.profiles p join auth.users u on u.id = p.id
                where p.id = $1 for update of p""",
            user_id,
        )
        if row is None:
            raise HTTPException(404, "User not found")
        if row["role"] == "admin":
            raise HTTPException(403, "Administrator accounts can't be deleted here")
        busy = await conn.fetchval(
            """select exists (select 1 from public.servers s
                               where (s.owner_id = $1 or s.freelancer_id = $1) and s.status in ('active', 'disputed'))
                   or exists (select 1 from public.tickets t
                               where (t.owner_id = $1 or t.assigned_freelancer_id = $1)
                                 and t.status in ('assigned', 'in_progress', 'delivered', 'disputed'))""",
            user_id,
        )
        if busy:
            raise HTTPException(
                409,
                "This user has an active or disputed project. Resolve or cancel it first, then delete the account.",
            )
        removed_tickets = int(await conn.fetchval("select count(*) from public.tickets where owner_id = $1", user_id) or 0)
        await conn.execute("delete from public.disputes where raised_by = $1", user_id)
        for table, column in (
            ("tickets", "assigned_freelancer_id"), ("disputes", "resolved_by"), ("change_requests", "created_by"),
            ("brief_versions", "created_by"), ("channels", "created_by"), ("milestones", "created_by"),
        ):
            await conn.execute(f"update public.{table} set {column} = null where {column} = $1", user_id)
        await conn.execute("delete from public.servers where owner_id = $1 or freelancer_id = $1", user_id)
        await conn.execute("delete from public.tickets where owner_id = $1", user_id)
        await conn.execute("delete from auth.users where id = $1", user_id)
    return {"id": user_id, "role": row["role"], "email": row["email"], "tickets_removed": removed_tickets}
