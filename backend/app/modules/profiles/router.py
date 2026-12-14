"""Freelancer profiles: the freelancer edits their own (resume-style details, no upload); clients can read any."""
from __future__ import annotations

import re
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import AfterValidator, BaseModel, Field

from app.core.auth import CurrentUser
from app.core.db import db, enqueue_job
from app.core.rate_limit import rate_limited

router = APIRouter(tags=["profiles"])

_COLS = """display_name, headline, bio, skills, min_project_budget, max_project_budget, availability, location,
           portfolio_url, github_url, categories, phone, contact_email, education, experience, extracurricular,
           certificates, project_links, onboarded"""


def _url(v: str) -> str:
    v = (v or "").strip()
    if v and not v.lower().startswith(("http://", "https://")):
        raise ValueError("Links must start with http:// or https://")
    return v


def _phone(v: str) -> str:
    v = (v or "").strip()
    if v and not re.fullmatch(r"\+?[0-9]{7,15}", v):
        raise ValueError("Phone number can only contain digits and an optional leading +, 7 to 15 digits long.")
    return v


def _email(v: str) -> str:
    v = (v or "").strip()
    if v and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", v):
        raise ValueError("Enter a valid email address.")
    return v


Link = Annotated[str, Field(max_length=300), AfterValidator(_url)]
Short = Annotated[str, Field(max_length=160)]
Long = Annotated[str, Field(max_length=1000)]


class Education(BaseModel):
    institution: Short = ""
    degree: Short = ""
    years: Annotated[str, Field(max_length=40)] = ""
    details: Long = ""


class Experience(BaseModel):
    company: Short = ""
    role: Short = ""
    period: Annotated[str, Field(max_length=60)] = ""
    details: Long = ""


class Activity(BaseModel):
    title: Short = ""
    details: Long = ""


class Certificate(BaseModel):
    title: Short = ""
    link: Link = ""


class ProjectLink(BaseModel):
    title: Short = ""
    url: Link = ""


class FreelancerProfileIn(BaseModel):
    display_name: Annotated[str, Field(max_length=80)] = ""
    headline: Annotated[str, Field(max_length=140)] = ""
    bio: Annotated[str, Field(max_length=1500)] = ""
    skills: list[Annotated[str, Field(max_length=40)]] = Field(default_factory=list, max_length=25)
    min_project_budget: float = Field(default=0, ge=0, le=100_000_000)
    availability: Literal["available", "part_time", "busy"] = "available"
    location: Annotated[str, Field(max_length=80)] = ""
    portfolio_url: Link | None = None
    github_url: Link | None = None
    categories: list[Annotated[str, Field(max_length=60)]] = Field(default_factory=list, max_length=12)
    phone: Annotated[str, Field(max_length=16), AfterValidator(_phone)] = ""
    contact_email: Annotated[str, Field(max_length=120), AfterValidator(_email)] = ""
    education: list[Education] = Field(default_factory=list, max_length=10)
    experience: list[Experience] = Field(default_factory=list, max_length=15)
    extracurricular: list[Activity] = Field(default_factory=list, max_length=15)
    certificates: list[Certificate] = Field(default_factory=list, max_length=20)
    project_links: list[ProjectLink] = Field(default_factory=list, max_length=20)
    complete: bool = False  # the onboarding wizard sets this on its last step


# Private contact details: only the owner, an admin, or a client with a *confirmed* project with this freelancer
# (a `servers` row only exists once the mutual proposal confirmation completed) may read them. Access is revoked while the
# project is archived or disputed (or its ticket is disputed / cancelled).
PRIVATE_FIELDS = ("phone", "contact_email")


async def _can_see_contact(viewer_id: Any, freelancer_id: Any) -> bool:
    if viewer_id == freelancer_id:
        return True
    return bool(
        await db.fetchval(
            """select exists (select 1 from profiles where id = $1 and role = 'admin')
                   or exists (
                        select 1 from servers s join tickets t on t.id = s.ticket_id
                         where s.owner_id = $1 and s.freelancer_id = $2
                           and s.status in ('active', 'completed')      -- archived / disputed projects revoke access
                           and t.status not in ('disputed', 'cancelled'))""",
            viewer_id,
            freelancer_id,
        )
    )


def _out(row: Any) -> dict[str, Any]:
    d = dict(row)
    d["min_project_budget"] = float(d["min_project_budget"] or 0)
    d["max_project_budget"] = float(d["max_project_budget"]) if d.get("max_project_budget") is not None else None
    for k in ("skills", "categories"):
        d[k] = list(d.get(k) or [])
    return d


async def _require_freelancer(user_id: Any) -> None:
    role = await db.fetchval("select role from profiles where id = $1", user_id)
    if role != "freelancer":
        raise HTTPException(status_code=403, detail="Only freelancer accounts have a freelancer profile.")


@router.get("/me/freelancer-profile", summary="My freelancer profile (created on first use)")
async def get_my_profile(user: CurrentUser) -> dict[str, Any]:
    await _require_freelancer(user.id)
    await db.execute("insert into freelancer_profiles (user_id) values ($1) on conflict (user_id) do nothing", user.id)
    return _out(await db.fetchrow(f"select {_COLS} from freelancer_profiles where user_id = $1", user.id))


@router.put("/me/freelancer-profile", summary="Save my freelancer profile; makes me discoverable to clients")
@rate_limited("profile_write")
async def put_my_profile(body: FreelancerProfileIn, user: CurrentUser) -> dict[str, Any]:
    await _require_freelancer(user.id)
    skills = list(dict.fromkeys(s.strip() for s in body.skills if s and s.strip()))[:25]
    categories = list(dict.fromkeys(c.strip() for c in body.categories if c and c.strip()))[:12]
    if body.complete and (not categories or not skills or len(body.phone.strip()) < 6 or "@" not in body.contact_email):
        raise HTTPException(422, "Choose at least one area, add your phone number and email, and add at least one skill.")
    dump = lambda items: [i.model_dump() for i in items]  # noqa: E731
    async with db.transaction() as conn:
        await conn.execute("insert into freelancer_profiles (user_id) values ($1) on conflict (user_id) do nothing", user.id)
        row = await conn.fetchrow(
            f"""update freelancer_profiles
                   set display_name = $2, headline = $3, bio = $4, skills = $5::text[], min_project_budget = $6,
                       availability = $7, available = ($7 <> 'busy'), location = $8, portfolio_url = $9, github_url = $10,
                       categories = $11::text[], phone = $12, contact_email = $13,
                       education = $14::jsonb, experience = $15::jsonb, extracurricular = $16::jsonb,
                       certificates = $17::jsonb, project_links = $18::jsonb,
                       onboarded = (onboarded or $19),
                       last_active_at = now(), updated_at = now()
                 where user_id = $1 returning {_COLS}""",
            user.id, body.display_name.strip(), body.headline.strip(), body.bio.strip(), skills,
            Decimal(str(body.min_project_budget)), body.availability, body.location.strip(),
            (body.portfolio_url or "").strip() or None, (body.github_url or "").strip() or None,
            categories, body.phone.strip(), body.contact_email.strip(),
            dump(body.education), dump(body.experience), dump(body.extracurricular),
            dump(body.certificates), dump(body.project_links), body.complete,
        )
        if body.display_name.strip():
            await conn.execute("update profiles set full_name = $2 where id = $1", user.id, body.display_name.strip())
        await enqueue_job(conn, "compute_freelancer_embedding", {"user_id": str(user.id)}, dedupe_key=f"freelancer_embedding:{user.id}")
    return _out(row)


@router.get("/freelancers/{freelancer_id}/profile", summary="A freelancer's profile (phone and email only after a confirmed project)")
async def get_freelancer_profile(freelancer_id: UUID, user: CurrentUser) -> dict[str, Any]:
    row = await db.fetchrow(
        f"select {_COLS}, coalesce(nullif(btrim(display_name), ''), (select full_name from profiles where id = user_id)) as name "
        "from freelancer_profiles where user_id = $1",
        freelancer_id,
    )
    if row is None:
        raise HTTPException(404, "Freelancer not found")
    out = {**_out(row), "id": str(freelancer_id)}
    if not await _can_see_contact(user.id, freelancer_id):
        for k in PRIVATE_FIELDS:
            out[k] = ""
        out["contact_hidden"] = True
    return out
