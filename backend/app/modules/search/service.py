"""Two-stage, explainable freelancer ranking.

Stage 1 (SQL):   available = true  AND  skills && required_skills  AND  min_project_budget <= budget_max
                 -> top 50 by pgvector cosine similarity.
                 If < 3 freelancers match the hard skills, semantic candidates (no skill filter) are merged in.
Stage 2 (Python): score = 0.50*relevance + 0.25*rating_adj + 0.15*completion_rate + 0.10*recency
                 then positions 4 and 8 (0-indexed 3 and 7) of the top 10 are reserved for the best "new talent".
"""
from __future__ import annotations

import hashlib
import logging
import math
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Sequence
from uuid import UUID

from fastapi import HTTPException

from app.core.ai_client import AIEngineError, get_ai_client, to_vector_literal, validate_embedding
from app.core.db import db
from app.modules.brief.service import TTLCache
from app.modules.search.schemas import RankedFreelancer, ScoreComponents, SearchRequest, SearchResponse

logger = logging.getLogger(__name__)

# --------------------------------------------------------------------------------- constants
W_RELEVANCE, W_RATING, W_COMPLETION, W_RECENCY = 0.50, 0.25, 0.15, 0.10
WEIGHTS = {"relevance": W_RELEVANCE, "rating_adj": W_RATING, "completion_rate": W_COMPLETION, "recency": W_RECENCY}
CANDIDATE_LIMIT = 50
HARD_MATCH_MIN = 3
NEW_TALENT_SLOTS = (3, 7)           # 0-indexed => 4th and 8th place
NEW_TALENT_MAX_REVIEWS = 3          # eligible when review_count < 3 ...
NEW_TALENT_MIN_RELEVANCE = 0.65     # ... and relevance >= 0.65
SEMANTIC_FALLBACK_MIN_RELEVANCE = 0.35
PRIOR_MEAN, PRIOR_WEIGHT = 4.0, 5   # Bayesian prior: 5 pseudo-reviews at 4.0 stars
RECENCY_HALF_SCALE_DAYS = 30.0


# --------------------------------------------------------------------------------- pure math
def rating_adj(rating_sum: float, review_count: int) -> float:
    """((5*4.0 + rating_sum) / (5 + review_count) - 1) / 4   -> Bayesian-smoothed rating mapped from [1,5] to [0,1]."""
    return ((PRIOR_WEIGHT * PRIOR_MEAN + float(rating_sum)) / (PRIOR_WEIGHT + review_count) - 1.0) / 4.0


def completion_rate(completed_count: int, accepted_count: int) -> float:
    """(completed + 1) / (accepted + 2)   -> Laplace-smoothed (client-cancelled excluded from accepted_count)."""
    return (completed_count + 1) / (accepted_count + 2)


def recency(last_active_at: datetime | None, now: datetime | None = None) -> float:
    """exp(-days_since_last_active / 30)"""
    if last_active_at is None:
        return 0.0
    now = now or datetime.now(timezone.utc)
    if last_active_at.tzinfo is None:
        last_active_at = last_active_at.replace(tzinfo=timezone.utc)
    days = max(0.0, (now - last_active_at).total_seconds() / 86400.0)
    return math.exp(-days / RECENCY_HALF_SCALE_DAYS)


def weighted_score(relevance: float, rating: float, completion: float, rec: float) -> float:
    return W_RELEVANCE * relevance + W_RATING * rating + W_COMPLETION * completion + W_RECENCY * rec


def _clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


@dataclass(frozen=True)
class Candidate:
    user_id: UUID
    display_name: str
    headline: str
    skills: list[str]
    min_project_budget: Decimal
    max_project_budget: Decimal | None
    rating_sum: float
    review_count: int
    accepted_count: int
    completed_count: int
    last_active_at: datetime | None
    cosine: float | None
    availability: str = "available"
    location: str = ""
    match_type: str = "hard_skill"


@dataclass(frozen=True)
class Scored:
    candidate: Candidate
    relevance: float
    rating_adj: float
    completion_rate: float
    recency: float
    score: float
    active_days_ago: int = 0
    matched_skills: list[str] = field(default_factory=list)
    is_new_talent_slot: bool = False

    @property
    def is_new_talent(self) -> bool:
        return self.candidate.review_count < NEW_TALENT_MAX_REVIEWS and self.relevance >= NEW_TALENT_MIN_RELEVANCE


def skill_overlap(required: Sequence[str], have: Sequence[str]) -> list[str]:
    have_set = {h.strip().lower() for h in have if h and h.strip()}
    return [s for s in required if s and s.strip().lower() in have_set]


def score_candidate(c: Candidate, required_skills: Sequence[str], now: datetime | None = None) -> Scored:
    now = now or datetime.now(timezone.utc)
    matched = skill_overlap(required_skills, c.skills)
    if c.cosine is not None:
        rel = _clamp01(c.cosine)
    else:
        rel = 0.5 * (len(matched) / len(required_skills)) if required_skills else 0.5
    r, comp, rec = rating_adj(c.rating_sum, c.review_count), completion_rate(c.completed_count, c.accepted_count), recency(c.last_active_at, now)
    days_ago = 0
    if c.last_active_at is not None:
        la = c.last_active_at if c.last_active_at.tzinfo else c.last_active_at.replace(tzinfo=timezone.utc)
        days_ago = max(0, int((now - la).total_seconds() // 86400))
    return Scored(c, rel, _clamp01(r), comp, rec, weighted_score(rel, _clamp01(r), comp, rec), days_ago, matched)


def apply_new_talent_slots(scored: Sequence[Scored], limit: int, slots: Sequence[int] = NEW_TALENT_SLOTS) -> list[Scored]:
    ranked = sorted(scored, key=lambda s: (-s.score, str(s.candidate.user_id)))
    n = min(limit, len(ranked))
    out: list[Scored] = []
    placed: set[UUID] = set()
    for pos in range(n):
        pick: Scored | None = None
        is_slot = False
        if pos in slots:
            pick = next((s for s in ranked if s.is_new_talent and s.candidate.user_id not in placed), None)
            is_slot = pick is not None
        if pick is None:
            pick = next(s for s in ranked if s.candidate.user_id not in placed)
        placed.add(pick.candidate.user_id)
        out.append(replace(pick, is_new_talent_slot=is_slot))
    return out


def rank_candidates(
    candidates: Sequence[Candidate], required_skills: Sequence[str], limit: int = 10, now: datetime | None = None
) -> list[Scored]:
    scored = []
    for c in candidates:
        s = score_candidate(c, required_skills, now)
        if c.match_type == "semantic_fallback" and c.cosine is not None and s.relevance < SEMANTIC_FALLBACK_MIN_RELEVANCE:
            continue
        scored.append(s)
    return apply_new_talent_slots(scored, limit)


# --------------------------------------------------------------------------------- DB stage 1
_CANDIDATE_SQL = """
select fp.user_id,
       coalesce(nullif(btrim(fp.display_name), ''), p.full_name, 'Freelancer') as display_name,
       fp.headline, fp.skills, fp.min_project_budget, fp.max_project_budget,
       fp.availability, fp.location, fp.last_active_at,
       coalesce(fs.rating_sum, 0)::float8   as rating_sum,
       coalesce(fs.review_count, 0)         as review_count,
       coalesce(fs.accepted_count, 0)       as accepted_count,
       coalesce(fs.completed_count, 0)      as completed_count,
       (case when $1::text is null or fp.embedding is null then null
             else 1 - (fp.embedding <=> $1::text::vector) end)::float8 as cosine,
       (select count(*) from unnest(fp.skills) s where lower(s) = any($2::text[]))::int as overlap_count
  from freelancer_profiles fp
  join profiles p on p.id = fp.user_id and p.role = 'freelancer'  -- never list admins or clients
  left join freelancer_stats fs on fs.user_id = fp.user_id
 where fp.available = true
   and ($3::numeric is null or fp.min_project_budget <= $3)
   and ($4::uuid is null or fp.user_id <> $4)
   and ($5::boolean or cardinality($2::text[]) = 0 or exists (select 1 from unnest(fp.skills) s where lower(s) = any($2::text[])))
   and ($7::text is null or fp.availability = $7)
 order by cosine desc nulls last, overlap_count desc, fp.last_active_at desc
 limit $6
"""


async def _fetch_candidates(
    vector_literal: str | None,
    skills: Sequence[str],
    budget_max: Decimal | None,
    exclude: UUID | None,
    *,
    semantic: bool,
    match_type: str,
    availability: str | None = None,
) -> list[Candidate]:
    avail_filter = None if (not availability or availability == "any") else availability
    norm_skills = [s.strip().lower() for s in skills if s and s.strip()]
    rows = await db.fetch(
        _CANDIDATE_SQL, vector_literal, norm_skills, budget_max, exclude, semantic, CANDIDATE_LIMIT, avail_filter
    )
    return [
        Candidate(
            user_id=r["user_id"], display_name=r["display_name"], headline=r["headline"], skills=list(r["skills"]),
            min_project_budget=r["min_project_budget"], max_project_budget=r["max_project_budget"],
            rating_sum=r["rating_sum"], review_count=r["review_count"],
            accepted_count=r["accepted_count"], completed_count=r["completed_count"],
            last_active_at=r["last_active_at"], cosine=r["cosine"],
            availability=r["availability"] or "available", location=r["location"] or "",
            match_type=match_type,
        )
        for r in rows
    ]


async def rank_freelancers(
    *, required_skills: Sequence[str], budget_max: Decimal | None, vector_literal: str | None,
    exclude_user_id: UUID | None = None, availability: str | None = None, limit: int = 10,
) -> SearchResponse:
    hard = await _fetch_candidates(
        vector_literal, required_skills, budget_max, exclude_user_id,
        semantic=False, match_type="hard_skill", availability=availability,
    )
    candidates = list(hard)
    fallback = False
    # Fewer than 3 skill matches: also list the other available freelancers (ranked by embedding when we have one,
    # otherwise by rating and activity) so a brand-new freelancer is never silently hidden.
    if len(hard) < HARD_MATCH_MIN:
        fallback = True
        seen = {c.user_id for c in hard}
        semantic = await _fetch_candidates(
            vector_literal, required_skills, budget_max, exclude_user_id,
            semantic=True, match_type="semantic_fallback", availability=availability,
        )
        candidates += [c for c in semantic if c.user_id not in seen]

    now = datetime.now(timezone.utc)
    ranked = rank_candidates(candidates, required_skills, limit, now)
    results = [_to_ranked(s) for s in ranked]
    return SearchResponse(
        results=results, candidates_considered=len(candidates), hard_match_count=len(hard), fallback_used=fallback, weights=WEIGHTS,
    )


def _to_ranked(s: Scored) -> RankedFreelancer:
    c = s.candidate
    r = lambda x: round(float(x), 6)  # noqa: E731
    return RankedFreelancer(
        user_id=c.user_id, display_name=c.display_name, headline=c.headline, skills=c.skills, matched_skills=s.matched_skills,
        min_project_budget=c.min_project_budget, max_project_budget=c.max_project_budget,
        availability=c.availability, location=c.location,
        rating_avg=round(c.rating_sum / c.review_count, 3) if c.review_count else None,
        review_count=c.review_count, completed_count=c.completed_count,
        completion_rate=r(s.completion_rate), active_days_ago=s.active_days_ago, score=r(s.score),
        components=ScoreComponents(relevance=r(s.relevance), rating_adj=r(s.rating_adj), completion_rate=r(s.completion_rate), recency=r(s.recency)),
        contributions=ScoreComponents(
            relevance=r(W_RELEVANCE * s.relevance), rating_adj=r(W_RATING * s.rating_adj),
            completion_rate=r(W_COMPLETION * s.completion_rate), recency=r(W_RECENCY * s.recency),
        ),
        is_new_talent=c.review_count < NEW_TALENT_MAX_REVIEWS,
        is_new_talent_slot=s.is_new_talent_slot, match_type=c.match_type,  # type: ignore[arg-type]
    )


# --------------------------------------------------------------------------------- query vectors
_query_vectors = TTLCache(256, 3600)


def ticket_embedding_text(title: str, brief: dict[str, Any] | None, skills: Sequence[str]) -> str:
    brief = brief or {}
    items = [i.get("text", "") for i in brief.get("items", []) if i.get("status") in ("confirmed", "change_request")]
    parts = [title, brief.get("summary", ""), "Requirements: " + "; ".join(items) if items else "", "Skills: " + ", ".join(skills)]
    return "\n".join(p for p in parts if p)[:8000]


def _normalize_query(text: str) -> str:
    return " ".join(text.strip().lower().split())


async def embed_query_literal(text: str) -> str | None:
    norm = _normalize_query(text)
    if not norm:
        return None
    client = get_ai_client()
    model_tag = getattr(client, "embed_model", None) or getattr(client, "model", "") or ""
    key = hashlib.sha256(f"{model_tag}:{norm}".encode()).hexdigest()
    hit = _query_vectors.get(key)
    if hit:
        return hit["literal"]
    try:
        vec = validate_embedding(await client.embed_text(text, task="query"))
    except AIEngineError as exc:
        logger.warning("query embedding unavailable, falling back to skill overlap: %s", exc)
        return None
    literal = to_vector_literal(vec)
    _query_vectors.put(key, {"literal": literal})
    return literal


async def rank_for_ticket(ticket_id: UUID, *, limit: int = 10, exclude_user_id: UUID | None = None) -> SearchResponse:
    row = await db.fetchrow(
        "select title, brief, skills, budget_max, embedding::text as emb from tickets where id = $1", ticket_id
    )
    if row is None:
        raise HTTPException(404, "Ticket not found")
    literal = row["emb"]
    if literal is None:
        literal = await embed_query_literal(ticket_embedding_text(row["title"], row["brief"], row["skills"]))
    return await rank_freelancers(
        required_skills=row["skills"], budget_max=row["budget_max"], vector_literal=literal, exclude_user_id=exclude_user_id, limit=limit
    )


async def search_freelancers(req: SearchRequest, user_id: UUID) -> SearchResponse:
    skills, budget_max, literal = list(req.required_skills), req.budget_max, None
    if req.ticket_id:
        row = await db.fetchrow(
            "select owner_id, title, brief, skills, budget_max, embedding::text as emb from tickets where id = $1", req.ticket_id
        )
        if row is None or row["owner_id"] != user_id:
            raise HTTPException(404, "Ticket not found")
        skills = skills or list(row["skills"])
        budget_max = budget_max if budget_max is not None else row["budget_max"]
        literal = row["emb"] or await embed_query_literal(ticket_embedding_text(row["title"], row["brief"], row["skills"]))
    if literal is None and req.query and req.query.strip():
        literal = await embed_query_literal(req.query)
    return await rank_freelancers(
        required_skills=skills, budget_max=budget_max, vector_literal=literal,
        exclude_user_id=user_id, availability=req.availability, limit=req.limit,
    )
