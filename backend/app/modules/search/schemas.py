from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

from app.core.types import Money, PositiveMoney, Skills


class SearchRequest(BaseModel):
    ticket_id: UUID | None = Field(default=None, description="Rank against one of your tickets")
    query: str | None = Field(default=None, max_length=5000, description="Free-text description used for semantic relevance")
    required_skills: Skills = Field(default_factory=list)
    budget_max: PositiveMoney | None = None
    availability: Literal["available", "part_time", "busy", "any"] | None = None
    limit: int = Field(default=10, ge=1, le=50)

    @model_validator(mode="after")
    def _need_something(self) -> "SearchRequest":
        # Allow broad browse when availability/budget_max is supplied or fallback gracefully
        return self


class ScoreComponents(BaseModel):
    relevance: float
    rating_adj: float
    completion_rate: float
    recency: float


class RankedFreelancer(BaseModel):
    user_id: UUID
    display_name: str
    headline: str
    skills: list[str]
    matched_skills: list[str]
    min_project_budget: Money
    max_project_budget: Money | None = None
    availability: str = "available"
    location: str = ""
    rating_avg: float | None = Field(description="Raw average rating (None when unreviewed)")
    review_count: int
    completed_count: int
    completion_rate: float
    active_days_ago: int = 0
    score: float = Field(description="0.50*relevance + 0.25*rating_adj + 0.15*completion_rate + 0.10*recency")
    components: ScoreComponents = Field(description="Raw, unweighted components in [0,1]")
    contributions: ScoreComponents = Field(description="Each component multiplied by its weight; sums to `score`")
    is_new_talent: bool = False
    is_new_talent_slot: bool = Field(description="True when placed in a reserved new-talent position (4th / 8th)")
    match_type: Literal["hard_skill", "semantic_fallback"]


class SearchResponse(BaseModel):
    results: list[RankedFreelancer]
    candidates_considered: int
    hard_match_count: int
    fallback_used: bool = Field(description="True when <3 freelancers matched hard skills and semantic candidates were added")
    weights: dict[str, float]
