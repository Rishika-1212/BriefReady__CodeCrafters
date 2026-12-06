"""Shared Pydantic types."""
from __future__ import annotations

from decimal import Decimal
from typing import Annotated

from pydantic import AfterValidator, Field, PlainSerializer


def normalize_skills(values: list[str]) -> list[str]:
    """lower-case, collapse whitespace, de-duplicate (order preserving), drop blanks."""
    out: dict[str, None] = {}
    for raw in values:
        s = " ".join(str(raw).strip().lower().split())
        if not s:
            continue
        if len(s) > 40:
            raise ValueError(f"skill too long (max 40 chars): {s[:20]}...")
        out.setdefault(s, None)
    return list(out)


# Exact decimal internally (NUMERIC(12,2)); JSON number on the wire.
Money = Annotated[
    Decimal,
    Field(max_digits=12, decimal_places=2),
    PlainSerializer(lambda v: float(v), return_type=float, when_used="json"),
]
PositiveMoney = Annotated[Money, Field(gt=0)]
NonNegativeMoney = Annotated[Money, Field(ge=0)]

Skills = Annotated[list[str], Field(max_length=30), AfterValidator(normalize_skills)]
