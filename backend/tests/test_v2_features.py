"""Unit tests for BriefReady v2 domain rules, schemas, and AI Copilot wiring.

All tests run without external DB or live Gemini calls (< 2s total).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from app.core.ai_client import BriefReadyPackageEngine
from app.core.config import Settings
from app.modules.reviews.service import evaluate_ranking_eligibility
from app.modules.search.schemas import SearchRequest
from app.modules.tickets.schemas import TicketCreate, TicketStatus
from app.modules.tickets.service import (
    MAX_OPEN_TICKETS_PER_CLIENT,
    MAX_PROPOSALS_PER_DAY_PER_FREELANCER,
    IllegalTransitionError,
    assert_transition,
)


def test_ticket_limits_and_withdrawal_transition():
    assert MAX_OPEN_TICKETS_PER_CLIENT == 5
    assert MAX_PROPOSALS_PER_DAY_PER_FREELANCER == 10
    # Withdrawal transition: assigned -> open
    assert_transition(TicketStatus.ASSIGNED, TicketStatus.OPEN)
    # Revision transition: delivered -> in_progress
    assert_transition(TicketStatus.DELIVERED, TicketStatus.IN_PROGRESS)
    with pytest.raises(IllegalTransitionError):
        assert_transition(TicketStatus.OPEN, TicketStatus.COMPLETED)


def test_ticket_create_schema_validates_budget_order():
    req = TicketCreate(
        title="Build storefront",
        raw_request="Build an online store with login and catalog",
        brief={"summary": "Online store", "items": [{"id": "i1", "text": "Storefront UI", "status": "confirmed"}]},
        readiness_score=80,
        skills=["React"],
        budget_min=20000,
        budget_max=50000,
    )
    assert req.budget_min == 20000
    with pytest.raises(ValueError):
        TicketCreate(
            title="Bad budget",
            raw_request="Build an online store with login",
            brief={"summary": "Online store", "items": [{"id": "i1", "text": "Storefront UI", "status": "confirmed"}]},
            readiness_score=80,
            skills=["React"],
            budget_min=60000,
            budget_max=20000,
        )


def test_search_request_supports_min_project_budget_filter():
    q = SearchRequest(
        required_skills=["React", "FastAPI"],
        budget_max=45000,
        availability="available",
        limit=10,
    )
    assert q.budget_max == 45000
    assert q.required_skills == ["react", "fastapi"]


def test_review_anti_gaming_eligibility_checks():
    now = datetime(2026, 6, 15, tzinfo=timezone.utc)
    old_acct = now - timedelta(days=30)
    new_acct = now - timedelta(days=2)
    started = now - timedelta(days=5)
    too_short_start = now - timedelta(days=1)

    ok, reason = evaluate_ranking_eligibility(
        reviewer_verified=True,
        reviewee_verified=True,
        reviewer_created_at=old_acct,
        project_started_at=started,
        project_completed_at=now,
        prior_pair_count=0,
        now=now,
    )
    assert ok is True and reason is None

    # Unverified email
    ok, reason = evaluate_ranking_eligibility(
        reviewer_verified=False,
        reviewee_verified=True,
        reviewer_created_at=old_acct,
        project_started_at=started,
        project_completed_at=now,
        prior_pair_count=0,
        now=now,
    )
    assert ok is False and "verified" in (reason or "").lower()

    # Account < 7 days old
    ok, reason = evaluate_ranking_eligibility(
        reviewer_verified=True,
        reviewee_verified=True,
        reviewer_created_at=new_acct,
        project_started_at=started,
        project_completed_at=now,
        prior_pair_count=0,
        now=now,
    )
    assert ok is False and "7 days" in (reason or "").lower()

    # Project duration < 3 days
    ok, reason = evaluate_ranking_eligibility(
        reviewer_verified=True,
        reviewee_verified=True,
        reviewer_created_at=old_acct,
        project_started_at=too_short_start,
        project_completed_at=now,
        prior_pair_count=0,
        now=now,
    )
    assert ok is False and "3 days" in (reason or "").lower()

    # Repeat pair
    ok, reason = evaluate_ranking_eligibility(
        reviewer_verified=True,
        reviewee_verified=True,
        reviewer_created_at=old_acct,
        project_started_at=started,
        project_completed_at=now,
        prior_pair_count=1,
        now=now,
    )
    assert ok is False and "first review" in (reason or "").lower()


async def test_briefready_package_engine_proposal_copilot_and_analysis():
    import briefready_ai

    s = Settings(
        _env_file=None,
        supabase_url="http://localhost:54321",
        supabase_secret_key="k",
        database_url="postgresql://x",
        gemini_api_key=None,
    )
    eng = BriefReadyPackageEngine(briefready_ai, s)
    brief = {
        "summary": "Spice Route React web app",
        "items": [
            {"id": "i1", "text": "Menu & cart UI", "status": "confirmed"},
            {"id": "i2", "text": "SMS notifications provider", "status": "tbc"},
        ],
    }

    draft = await eng.draft_proposal(
        brief,
        title="Spice Route Web App",
        budget_min=60000,
        budget_max=90000,
        freelancer_headline="Full-stack React engineer",
        freelancer_skills=["React", "Node.js"],
    )
    assert draft["suggested_price"] > 0
    assert draft["suggested_timeline_days"] >= 1
    assert any("SMS notifications" in a for a in draft["assumptions"])
    assert draft["tbc_factor"] == pytest.approx(0.5, abs=0.01)
    assert draft["proposal_note"]


def test_brief_request_enforces_10k_char_limit_and_spacy_memory_pipes():
    from app.modules.brief.schemas import BriefAnalyzeRequest
    from briefready_ai.preprocessor import get_nlp

    ok_req = BriefAnalyzeRequest(text="A" * 10000)
    assert len(ok_req.raw_request or "") == 10000
    with pytest.raises(ValueError):
        BriefAnalyzeRequest(text="A" * 10001)

    nlp = get_nlp()
    if nlp is not None:
        assert "parser" not in nlp.pipe_names
        assert "textcat" not in nlp.pipe_names


def test_health_reports_database_and_gemini_readiness(monkeypatch):
    from fastapi.testclient import TestClient
    from app.core.db import db
    from app.main import create_app

    async def fake_ping() -> bool:
        return True

    monkeypatch.setattr(db, "ping", fake_ping)
    r = TestClient(create_app()).get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["database"] == "up"
    assert body["gemini"] in ("ready", "unconfigured")
    assert "ai_engine_mode" in body


def test_qa_regressions_auth_search_currency_and_duration():
    from app.core.ai_client import _brief_output_to_dict
    from app.core.auth import _claim_email_verified
    from app.modules.search.service import skill_overlap
    from briefready_ai.preprocessor import preprocess
    from briefready_ai.schemas import BriefOutput, ProjectArchetype, RequirementCategory, RequirementItem, RequirementStatus

    # Spoofed user_metadata email_verified=True without email_confirmed_at must NOT pass JWT check
    assert _claim_email_verified({"is_anonymous": False, "email_verified": True, "user_metadata": {"email_verified": True}}) is None
    assert _claim_email_verified({"is_anonymous": False, "email_verified": False}) is False
    assert _claim_email_verified({"is_anonymous": False, "email_confirmed_at": "2026-01-01T00:00:00Z"}) is True

    # Case-insensitive skill overlap
    assert skill_overlap(["react", "SvelteKit"], ["React", "FastAPI"]) == ["react"]

    # Abbreviated durations ("3 wks"), Hindi currency ("35 hazar"), and Hinglish urgency ("jaldi")
    pre = preprocess("Delivery in 3 wks, kharcha 35 hazar max, jaldi chahiye")
    assert any(e.label == "DATE" and "3 wks" in e.text.lower() for e in pre.entities)
    assert any(e.label == "MONEY" and "35 hazar" in e.text.lower() for e in pre.entities)
    assert any(v.term == "ASAP" for v in pre.vague_flags)

    # _brief_output_to_dict extracts "35 hazar" -> 35000.0
    sample = BriefOutput(
        source_text="App kharcha 35 hazar",
        title="Kirana App",
        summary="App",
        archetype=ProjectArchetype.MOBILE_APP,
        confirmed=[RequirementItem(id="c1", label="Budget", description="35k", category=RequirementCategory.BUDGET, status=RequirementStatus.CONFIRMED)],
        entities=pre.entities,
        readiness={"total_score": 30.0, "band": "not_ready", "categories": []},
    )
    doc = _brief_output_to_dict(sample)
    assert doc["budget_min"] == 35000.0 and doc["budget_max"] == 35000.0
