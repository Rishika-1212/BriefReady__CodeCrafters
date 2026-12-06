from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class ReviewCreate(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=2000)


class ReviewOut(BaseModel):
    id: UUID
    server_id: UUID
    reviewer_id: UUID
    reviewer_name: str | None = None
    reviewee_id: UUID
    reviewee_name: str | None = None
    reviewee_role: Literal["owner", "freelancer"]
    rating: int
    comment: str
    counts_for_ranking: bool = True
    ineligible_reason: str | None = None
    created_at: datetime
