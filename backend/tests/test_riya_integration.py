"""Integration guards for the freelancer onboarding / plans / profiles modules."""
from __future__ import annotations

import uuid

import pytest
from fastapi.routing import APIRoute

from app.core.rate_limit import POLICY_NAMES
from app.main import create_app
from app.modules.profiles import router as profiles


def _routes():
    from app.modules.plans.router import router as plans_router
    from app.modules.profiles.router import router as profiles_router

    return [r for rt in (plans_router, profiles_router) for r in rt.routes if isinstance(r, APIRoute)]


def test_no_account_enumeration_endpoint():
    paths = create_app().openapi()["paths"]
    assert not [p for p in paths if "email-exists" in p]
    assert "/api/v1/servers/{server_id}/plan" in paths  # the new routers are mounted


@pytest.mark.parametrize("path,method,policy", [
    ("/servers/{server_id}/plan/generate", "POST", "plan_ai"),
    ("/servers/{server_id}/plan/assets", "POST", "plan_ai"),
    ("/servers/{server_id}/plan/prompt", "POST", "plan_ai"),
    ("/servers/{server_id}/plan/submit", "POST", "plan"),
    ("/servers/{server_id}/plan/respond", "POST", "plan"),
    ("/servers/{server_id}/collaborators", "POST", "plan"),
    ("/me/freelancer-profile", "PUT", "profile_write"),
])
def test_sensitive_routes_have_policies(path, method, policy):
    assert policy in POLICY_NAMES
    match = [r for r in _routes() if r.path == path and method in r.methods]
    assert match, path
    assert getattr(match[0].endpoint, "__rate_limit_policy__", None) == policy


@pytest.mark.parametrize("path", [
    "/servers/{server_id}/plan/submit",
    "/servers/{server_id}/plan/respond",
    "/servers/{server_id}/collaborators",
    "/servers/{server_id}/plan/generate",
])
def test_state_changing_plan_routes_use_idempotency(path):
    r = [x for x in _routes() if x.path == path][0]
    names = [d.call.__name__ for d in r.dependant.dependencies]
    assert "dependency" in names  # the Idempotent(...) guard


class _Row(dict):
    pass


@pytest.mark.asyncio
async def test_contact_details_hidden_until_confirmed_project(monkeypatch):
    freelancer, client, other = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    base = {
        "display_name": "F", "headline": "", "bio": "", "skills": [], "min_project_budget": 0, "max_project_budget": None,
        "availability": "available", "location": "", "portfolio_url": None, "github_url": None, "categories": [],
        "phone": "+911234567890", "contact_email": "f@example.com", "education": [], "experience": [],
        "extracurricular": [], "certificates": [], "project_links": [], "onboarded": True, "name": "F",
    }

    class FakeDb:
        async def fetchrow(self, *a, **k):
            return _Row(base)

        async def fetchval(self, sql, viewer, target):
            return viewer == client  # only the client with a confirmed server may see it

    monkeypatch.setattr(profiles, "db", FakeDb())

    class U:  # minimal AuthUser stand-in
        def __init__(self, id):
            self.id = id

    stranger = await profiles.get_freelancer_profile(freelancer, U(other))
    assert stranger["phone"] == "" and stranger["contact_email"] == "" and stranger["contact_hidden"] is True

    owner = await profiles.get_freelancer_profile(freelancer, U(freelancer))
    assert owner["phone"] == "+911234567890" and "contact_hidden" not in owner

    confirmed_client = await profiles.get_freelancer_profile(freelancer, U(client))
    assert confirmed_client["contact_email"] == "f@example.com"
