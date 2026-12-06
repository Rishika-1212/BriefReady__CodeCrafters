"""Gated, anti-gaming project reviews that feed freelancer ranking stats.

Anti-gaming eligibility (`counts_for_ranking = true` only when ALL hold):
  1. Both reviewer and reviewee have verified emails (and are not guests).
  2. Reviewer account is >= 7 days old.
  3. Project lasted >= 3 days (`completed_at - assigned_at >= 3 days`).
  4. First ranking-eligible review for this `(reviewer_id, reviewee_id)` pair.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from uuid import UUID

import asyncpg
from fastapi import HTTPException

from app.core.db import db
from app.modules.reviews.schemas import ReviewCreate, ReviewOut
from app.modules.servers.service import require_member

logger = logging.getLogger(__name__)
_COLS = (
    "r.id, r.server_id, r.reviewer_id, r.reviewee_id, r.reviewee_role, "
    "r.rating, r.comment, r.counts_for_ranking, r.ineligible_reason, r.created_at, "
    "pr1.full_name as reviewer_name, pr2.full_name as reviewee_name"
)
MIN_ACCOUNT_AGE = timedelta(days=7)
MIN_PROJECT_DURATION = timedelta(days=3)


def evaluate_ranking_eligibility(
    *,
    reviewer_verified: bool,
    reviewee_verified: bool,
    reviewer_created_at: datetime | None,
    project_started_at: datetime | None,
    project_completed_at: datetime | None,
    prior_pair_count: int,
    now: datetime | None = None,
) -> tuple[bool, str | None]:
    now = now or datetime.now(timezone.utc)
    if not (reviewer_verified and reviewee_verified):
        return False, "Both accounts must have verified emails to count toward ranking"
    if reviewer_created_at is None:
        return False, "Account age could not be verified"
    rc = reviewer_created_at if reviewer_created_at.tzinfo else reviewer_created_at.replace(tzinfo=timezone.utc)
    if now - rc < MIN_ACCOUNT_AGE:
        return False, "Reviewer account must be at least 7 days old to count toward ranking"
    if project_started_at is None or project_completed_at is None:
        return False, "Project duration could not be verified"
    ps = project_started_at if project_started_at.tzinfo else project_started_at.replace(tzinfo=timezone.utc)
    pc = project_completed_at if project_completed_at.tzinfo else project_completed_at.replace(tzinfo=timezone.utc)
    if pc - ps < MIN_PROJECT_DURATION:
        return False, "Project must span at least 3 days to count toward ranking"
    if prior_pair_count > 0:
        return False, "Only the first review between the same two users counts toward ranking"
    return True, None


async def create_review(server_id: UUID, user_id: UUID, body: ReviewCreate) -> ReviewOut:
    async with db.transaction() as conn:
        await require_member(conn, server_id, user_id)
        s = await conn.fetchrow(
            """select s.owner_id, s.freelancer_id, s.created_at as server_created_at,
                      t.status as ticket_status, t.assigned_at, t.completed_at
                 from servers s
                 join tickets t on t.id = s.ticket_id
                where s.id = $1 for update of s""",
            server_id,
        )
        if s["ticket_status"] != "completed":
            raise HTTPException(409, f"Reviews are only allowed once the project is completed (it is '{s['ticket_status']}')")
        m = await conn.fetchrow(
            "select count(*)::int as total, count(*) filter (where status <> 'accepted')::int as unaccepted from milestones where server_id = $1",
            server_id,
        )
        if m["total"] == 0 or m["unaccepted"] > 0:
            raise HTTPException(409, "All milestones must be accepted before reviewing")
        if await conn.fetchval("select 1 from reviews where server_id = $1 and reviewer_id = $2", server_id, user_id):
            raise HTTPException(409, "You have already reviewed this project")

        reviewee_id, role = (s["freelancer_id"], "freelancer") if user_id == s["owner_id"] else (s["owner_id"], "owner")

        reviewer_info = await conn.fetchrow(
            """select (to_jsonb(u) ->> 'email_confirmed_at') is not null and not coalesce(p.is_guest, false) as verified,
                      coalesce((to_jsonb(u) ->> 'created_at')::timestamptz, p.created_at) as created_at
                 from auth.users u left join profiles p on p.id = u.id where u.id = $1""",
            user_id,
        )
        reviewee_info = await conn.fetchrow(
            """select (to_jsonb(u) ->> 'email_confirmed_at') is not null and not coalesce(p.is_guest, false) as verified
                 from auth.users u left join profiles p on p.id = u.id where u.id = $1""",
            reviewee_id,
        )
        prior_count = await conn.fetchval(
            "select count(*) from reviews where reviewer_id = $1 and reviewee_id = $2 and counts_for_ranking = true",
            user_id, reviewee_id,
        )

        counts_for_ranking, reason = evaluate_ranking_eligibility(
            reviewer_verified=bool(reviewer_info and reviewer_info["verified"]),
            reviewee_verified=bool(reviewee_info and reviewee_info["verified"]),
            reviewer_created_at=reviewer_info["created_at"] if reviewer_info else None,
            project_started_at=s["assigned_at"] or s["server_created_at"],
            project_completed_at=s["completed_at"] or datetime.now(timezone.utc),
            prior_pair_count=int(prior_count or 0),
        )

        try:
            inserted_id = await conn.fetchval(
                """insert into reviews (server_id, reviewer_id, reviewee_id, reviewee_role, rating, comment, counts_for_ranking, ineligible_reason)
                   values ($1, $2, $3, $4, $5, $6, $7, $8) returning id""",
                server_id, user_id, reviewee_id, role, body.rating, body.comment.strip(), counts_for_ranking, reason,
            )
        except asyncpg.UniqueViolationError:
            raise HTTPException(409, "You have already reviewed this project") from None
        if role == "freelancer":
            await conn.execute("select recompute_freelancer_stats($1)", reviewee_id)
        row = await conn.fetchrow(
            f"""select {_COLS} from reviews r
                  left join profiles pr1 on pr1.id = r.reviewer_id
                  left join profiles pr2 on pr2.id = r.reviewee_id
                 where r.id = $1""",
            inserted_id,
        )
    return ReviewOut.model_validate(dict(row))


async def list_reviews(server_id: UUID, user_id: UUID) -> list[ReviewOut]:
    await require_member(db, server_id, user_id)
    rows = await db.fetch(
        f"""select {_COLS} from reviews r
              left join profiles pr1 on pr1.id = r.reviewer_id
              left join profiles pr2 on pr2.id = r.reviewee_id
             where r.server_id = $1 order by r.created_at""",
        server_id,
    )
    return [ReviewOut.model_validate(dict(r)) for r in rows]
