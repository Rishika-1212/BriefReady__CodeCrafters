"""General dispute reports: HTTP-level authorization, validation and routing (service stubbed; no DB needed).

The database behaviour (persistence, role/project validation, unified admin queue, review workflow) was verified
against a real Supabase database; see the migration 012 notes in the README.
"""
from datetime import datetime, timezone
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from tests.test_auth import SUB, token

OTHER = "0b6f1c3e-6c2d-4f6c-9a11-3f5a2b7c9d02"
REPORT_ID = "11111111-2222-4333-8444-555555555555"
GOOD = "The other party stopped responding after the second milestone and ignored requests."


@pytest.fixture(scope="module")
def client():
    from app.main import create_app
    return TestClient(create_app())


def _auth(tok=None):
    return {"Authorization": f"Bearer {tok or token()}"}


def _stub_role(monkeypatch, role):
    import app.core.auth as auth_mod

    async def fake_fetchval(sql, *args):
        return role

    monkeypatch.setattr(auth_mod.db, "fetchval", fake_fetchval)


def _item(**over):
    from app.modules.reports.schemas import AdminDisputeItem
    base = dict(id=UUID(REPORT_ID), kind="general", reason=GOOD, status="open", created_at=datetime.now(timezone.utc),
                reporter_name="A", reporter_role="client", reported_target="admin", reported_name="BriefReady admin team")
    return AdminDisputeItem(**{**base, **over})


@pytest.fixture
def stub(monkeypatch):
    import app.modules.reports.service as svc
    from app.modules.reports.schemas import ReportOut
    calls = []

    async def create_report(uid, body):
        calls.append(("create", uid, body))
        return ReportOut(id=UUID(REPORT_ID), reported_target=body.target_type, reason=body.reason, status="open",
                         created_at=datetime.now(timezone.utc))

    async def review_report(rid, admin_id, body):
        calls.append(("review", rid, admin_id, body))
        return _item(status=body.status or "open", admin_notes=body.admin_notes)

    async def search_people(uid, q):
        calls.append(("people", uid, q))
        return []

    async def list_projects(uid, with_user=None):
        calls.append(("projects", uid, with_user))
        return []

    for n, f in [("create_report", create_report), ("review_report", review_report),
                 ("search_people", search_people), ("list_projects", list_projects)]:
        monkeypatch.setattr(svc, n, f)
    return calls


@pytest.mark.parametrize("method,path", [
    ("get", "/api/v1/reports/people"), ("get", "/api/v1/reports/projects"), ("get", "/api/v1/reports/mine"),
    ("post", "/api/v1/reports"), ("patch", f"/api/v1/admin/reports/{REPORT_ID}"),
])
def test_endpoints_require_a_token(client, method, path):
    assert getattr(client, method)(path).status_code == 401


def test_submit_reaches_the_service_with_the_callers_id(client, stub):
    r = client.post("/api/v1/reports", json={"target_type": "user", "reported_user_id": OTHER, "reason": GOOD}, headers=_auth())
    assert r.status_code == 201 and r.json()["status"] == "open"
    assert stub[0][0] == "create" and stub[0][1] == UUID(SUB) and stub[0][2].reported_user_id == UUID(OTHER)


def test_caller_identity_cannot_be_supplied_in_the_body(client, stub):
    r = client.post("/api/v1/reports", json={"target_type": "admin", "reason": GOOD, "reporter_id": OTHER}, headers=_auth())
    assert r.status_code == 201 and stub[0][1] == UUID(SUB)


@pytest.mark.parametrize("body", [
    {"target_type": "user", "reported_user_id": OTHER, "reason": "too short"},
    {"target_type": "user", "reported_user_id": OTHER, "reason": "x" * 2001},
    {"target_type": "user", "reason": GOOD},
    {"target_type": "admin", "reported_user_id": OTHER, "reason": GOOD},
    {"target_type": "nobody", "reason": GOOD},
    {"target_type": "user", "reported_user_id": "not-a-uuid", "reason": GOOD},
])
def test_invalid_reports_are_rejected_before_the_service(client, stub, body):
    assert client.post("/api/v1/reports", json=body, headers=_auth()).status_code == 422
    assert stub == []


@pytest.mark.parametrize("role", ["client", "freelancer", None])
def test_only_admins_can_review_reports(client, monkeypatch, stub, role):
    _stub_role(monkeypatch, role)
    r = client.patch(f"/api/v1/admin/reports/{REPORT_ID}", json={"status": "resolved"}, headers=_auth())
    assert r.status_code == 403 and stub == []


def test_admin_review_updates_status_and_notes(client, monkeypatch, stub):
    _stub_role(monkeypatch, "admin")
    r = client.patch(f"/api/v1/admin/reports/{REPORT_ID}", json={"status": "under_review", "admin_notes": "Looking"}, headers=_auth())
    assert r.status_code == 200 and r.json()["status"] == "under_review" and r.json()["admin_notes"] == "Looking"
    assert stub[0][2] == UUID(SUB)


@pytest.mark.parametrize("body", [{}, {"status": "open"}, {"status": "deleted"}])
def test_review_validation(client, monkeypatch, stub, body):
    _stub_role(monkeypatch, "admin")
    assert client.patch(f"/api/v1/admin/reports/{REPORT_ID}", json=body, headers=_auth()).status_code == 422


def test_admin_queue_endpoint_returns_both_kinds(client, monkeypatch):
    import app.modules.tickets.service as tsvc
    _stub_role(monkeypatch, "admin")

    async def fake(status_=None):
        return [_item(), _item(id=UUID(OTHER), kind="project", ticket_id=UUID(OTHER), ticket_title="Site")]

    monkeypatch.setattr(tsvc, "list_disputes", fake)
    r = client.get("/api/v1/admin/disputes", headers=_auth())
    assert r.status_code == 200 and [d["kind"] for d in r.json()] == ["general", "project"]
    assert r.json()[0]["ticket_id"] is None and r.json()[0]["reported_name"] == "BriefReady admin team"


def test_people_and_projects_pass_query_params(client, stub):
    assert client.get("/api/v1/reports/people?q=ana", headers=_auth()).status_code == 200
    assert client.get(f"/api/v1/reports/projects?with_user={OTHER}", headers=_auth()).status_code == 200
    assert stub[0][:3] == ("people", UUID(SUB), "ana") and stub[1][2] == UUID(OTHER)


def test_mask_email_and_like_escaping():
    from app.modules.reports.service import like_pattern, mask_email
    assert mask_email("priya@example.com") == "p***@example.com" and mask_email(None) is None
    assert like_pattern("50%_off") == "%50\\%\\_off%"
