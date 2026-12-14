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
from app.modules.admin.schemas import (
    ClientDetail, ClientStats, ClientSummary, ClientTicket, Collaborator, DisputeRef, FreelancerDetail,
    FreelancerProject, FreelancerProposal, FreelancerStats, FreelancerSummary, Page, PastProject,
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
                  from public.disputes dd join public.tickets tt on tt.id = dd.ticket_id
                 where tt.owner_id = pg.id) d on true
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
    profile, tickets, stats, freelancers, disputes = await asyncio.gather(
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
                       case when fprof.id is null then null else {_name('fprof', 'ffp', 'fu')} end as freelancer_name
                  from public.tickets t
                  left join lateral (
                    select ss.id, ss.status, ss.agreed_price, ss.freelancer_id
                      from public.servers ss where ss.ticket_id = t.id
                     order by (ss.status = 'archived'), ss.created_at desc limit 1) s on true
                  left join lateral (select count(*) as n from public.proposals pr where pr.ticket_id = t.id) pc on true
                  left join public.profiles fprof on fprof.id = coalesce(s.freelancer_id, t.assigned_freelancer_id)
                  left join public.freelancer_profiles ffp on ffp.user_id = fprof.id
                  left join auth.users fu on fu.id = fprof.id
                 where t.owner_id = $1
                 order by t.created_at desc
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
                      (select count(*) from public.servers where owner_id = $1 and status = 'completed')      as projects_completed,
                      (select count(*) from public.servers where owner_id = $1 and status = 'disputed')       as projects_disputed,
                      (select count(*) from public.disputes d join public.tickets t on t.id = d.ticket_id
                        where t.owner_id = $1)                                                               as disputes_count""",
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
        db.fetch(
            """select d.id, d.ticket_id, t.title as ticket_title, d.status, d.resolution, d.reason, d.created_at
                 from public.disputes d join public.tickets t on t.id = d.ticket_id
                where t.owner_id = $1
                order by d.created_at desc""",
            client_id,
        ),
    )
    if profile is None:
        raise HTTPException(404, "Client not found")
    return ClientDetail(
        **dict(profile),
        stats=ClientStats.model_validate(dict(stats or {})),
        tickets=[ClientTicket.model_validate(dict(r)) for r in tickets],
        freelancers=[Collaborator.model_validate(dict(r)) for r in freelancers],
        disputes=[DisputeRef.model_validate(dict(r)) for r in disputes],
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
    profile, projects, proposals, stats, clients, past = await asyncio.gather(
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
                       s.created_at, t.completed_at
                  from public.servers s
                  join public.tickets t on t.id = s.ticket_id
                  join public.profiles cp on cp.id = s.owner_id
                  left join auth.users cu on cu.id = cp.id
                 where s.freelancer_id = $1
                 order by s.created_at desc""",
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
                      (select count(*) from public.servers where freelancer_id = $1 and status = 'disputed')     as projects_disputed,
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
    )
    if profile is None:
        raise HTTPException(404, "Freelancer not found")
    return FreelancerDetail(
        **dict(profile),
        stats=FreelancerStats.model_validate(dict(stats or {})),
        projects=[FreelancerProject.model_validate(dict(r)) for r in projects],
        proposals=[FreelancerProposal.model_validate(dict(r)) for r in proposals],
        clients=[Collaborator.model_validate(dict(r)) for r in clients],
        past_projects=[PastProject.model_validate(dict(r)) for r in past],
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
