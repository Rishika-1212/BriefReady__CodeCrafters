"""Admin-issued warnings: validated against the report, stored permanently, delivered through the recipient's inbox.

Issuing a warning only inserts a row in `public.user_warnings`. It never touches accounts, projects, milestones or the
status of the report / dispute it refers to.
"""
from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import HTTPException

from app.core.db import db
from app.modules.reports.service import _name
from app.modules.warnings.schemas import AdminWarningOut, WarningCreate, WarningOut

ADMIN_LIST_LIMIT = 200


async def _recipient_of(body: WarningCreate) -> tuple[UUID, str]:
    """The user the selected report / dispute is ABOUT (never the reporter). Returns (user_id, role)."""
    if body.report_id is not None:
        row = await db.fetchrow(
            "select reported_target, reported_user_id, reported_user_role from public.general_disputes where id = $1",
            body.report_id,
        )
        if row is None:
            raise HTTPException(404, "Report not found")
        if row["reported_target"] != "user" or row["reported_user_id"] is None:
            raise HTTPException(422, "This report has no identifiable reported user to warn")
        return row["reported_user_id"], row["reported_user_role"]
    row = await db.fetchrow(
        """select d.raised_by, t.owner_id, t.assigned_freelancer_id, s.freelancer_id as server_freelancer
             from public.disputes d
             join public.tickets t on t.id = d.ticket_id
             left join public.servers s on s.id = d.server_id
            where d.id = $1""",
        body.dispute_id,
    )
    if row is None:
        raise HTTPException(404, "Dispute not found")
    freelancer = row["server_freelancer"] or row["assigned_freelancer_id"]
    if row["raised_by"] == row["owner_id"]:
        other, role = freelancer, "freelancer"
    else:
        other, role = row["owner_id"], "client"
    if other is None:
        raise HTTPException(422, "This dispute has no identifiable counterpart to warn")
    return other, role


async def issue_warning(admin_id: UUID, body: WarningCreate) -> AdminWarningOut:
    recipient, _role = await _recipient_of(body)
    if body.user_id != recipient:
        raise HTTPException(422, "The selected user is not the reported user of this report")
    prof = await db.fetchrow("select role, is_guest from public.profiles where id = $1", recipient)
    if prof is None:
        raise HTTPException(404, "The reported user no longer exists")
    if prof["role"] not in ("client", "freelancer") or prof["is_guest"]:
        raise HTTPException(422, "Warnings can only be sent to client or freelancer accounts")
    if recipient == admin_id:
        raise HTTPException(422, "You can't warn yourself")
    warning_id = await db.fetchval(
        """insert into public.user_warnings (user_id, report_id, dispute_id, issued_by, title, message, admin_note)
           values ($1, $2, $3, $4, $5, $6, $7) returning id""",
        recipient, body.report_id, body.dispute_id, admin_id, body.title, body.message, body.admin_note,
    )
    return await get_admin_warning(warning_id)


_ADMIN_SELECT = f"""
  select w.id, w.user_id, {_name('up', 'ufp', 'uu')} as user_name, up.role as user_role,
         w.report_id, w.dispute_id,
         case when w.report_id is not null then 'general' when w.dispute_id is not null then 'project' end as source_kind,
         coalesce(gt.id, dt.id) as ticket_id, coalesce(gt.title, dt.title) as ticket_title,
         w.issued_by, {_name('ap', 'afp', 'au')} as issued_by_name,
         w.title, w.message, w.admin_note, w.is_read, w.created_at, w.read_at
    from public.user_warnings w
    left join public.profiles up on up.id = w.user_id
    left join public.freelancer_profiles ufp on ufp.user_id = up.id
    left join auth.users uu on uu.id = up.id
    left join public.profiles ap on ap.id = w.issued_by
    left join public.freelancer_profiles afp on afp.user_id = ap.id
    left join auth.users au on au.id = ap.id
    left join public.general_disputes g on g.id = w.report_id
    left join public.tickets gt on gt.id = g.ticket_id
    left join public.disputes d on d.id = w.dispute_id
    left join public.tickets dt on dt.id = d.ticket_id"""


async def get_admin_warning(warning_id: UUID) -> AdminWarningOut:
    row = await db.fetchrow(_ADMIN_SELECT + " where w.id = $1", warning_id)
    if row is None:
        raise HTTPException(404, "Warning not found")
    return AdminWarningOut.model_validate(dict(row))


async def list_admin_warnings(user_id: UUID | None = None, limit: int = ADMIN_LIST_LIMIT) -> list[AdminWarningOut]:
    rows = await db.fetch(
        _ADMIN_SELECT + " where ($1::uuid is null or w.user_id = $1) order by w.created_at desc limit $2", user_id, limit,
    )
    return [AdminWarningOut.model_validate(dict(r)) for r in rows]


async def list_for_user(user_id: UUID, limit: int = 100) -> list[AdminWarningOut]:
    """Admin view of one user's warning history (used on the admin client / freelancer profile)."""
    return await list_admin_warnings(user_id, limit)


# ------------------------------------------------------------------------------------------- recipient side
def _mine_row(r: Any) -> WarningOut:
    ref = None
    if r["report_id"] is not None:
        ref = f"Report #{str(r['report_id'])[:8]}"
    elif r["dispute_id"] is not None:
        ref = f"Dispute #{str(r['dispute_id'])[:8]}"
    return WarningOut(
        id=r["id"], title=r["title"], message=r["message"], is_read=r["is_read"], created_at=r["created_at"],
        read_at=r["read_at"], reference=ref, ticket_id=r["ticket_id"], ticket_title=r["ticket_title"],
    )


# The related project is shown only when the recipient is actually a party to it (a report's project is picked by the
# reporter and may not involve the reported user).
_MINE_SELECT = """
  select w.id, w.title, w.message, w.is_read, w.created_at, w.read_at, w.report_id, w.dispute_id,
         pt.id as ticket_id, pt.title as ticket_title
    from public.user_warnings w
    left join public.general_disputes g on g.id = w.report_id
    left join public.disputes d on d.id = w.dispute_id
    left join public.tickets pt
           on pt.id = coalesce(g.ticket_id, d.ticket_id)
          and (pt.owner_id = w.user_id or pt.assigned_freelancer_id = w.user_id)"""


async def list_mine(user_id: UUID) -> list[WarningOut]:
    rows = await db.fetch(_MINE_SELECT + " where w.user_id = $1 order by w.created_at desc limit 100", user_id)
    return [_mine_row(r) for r in rows]


async def mark_read(user_id: UUID, warning_id: UUID) -> WarningOut:
    # Scoped to the recipient: someone else's warning looks exactly like a missing one.
    updated = await db.fetchval(
        """update public.user_warnings set is_read = true, read_at = coalesce(read_at, now())
            where id = $1 and user_id = $2 returning id""",
        warning_id, user_id,
    )
    if updated is None:
        raise HTTPException(404, "Warning not found")
    row = await db.fetchrow(_MINE_SELECT + " where w.id = $1 and w.user_id = $2", warning_id, user_id)
    return _mine_row(row)
