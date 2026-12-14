"""Admin warnings: HTTP-level authorization, validation and routing (service stubbed; no DB needed).

Persistence, recipient validation, read tracking, history and the no-side-effects rule were verified against the real
Supabase database (migration 013); see the README.
"""
from datetime import datetime, timezone
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from tests.test_auth import SUB, token

WID = "11111111-2222-4333-8444-555555555555"
REPORT = "21111111-2222-4333-8444-555555555555"
TARGET = "0b6f1c3e-6c2d-4f6c-9a11-3f5a2b7c9d02"
MSG = "We have received a report concerning your conduct on BriefReady. Please follow our guidelines."


@pytest.fixture(scope="module")
def client():
    from app.main import create_app
    return TestClient(create_app())


def _auth():
    return {"Authorization": f"Bearer {token()}"}


def _role(monkeypatch, role):
    import app.core.auth as auth_mod

    async def fake_fetchval(sql, *args):
        return role

    monkeypatch.setattr(auth_mod.db, "fetchval", fake_fetchval)


def _admin_out():
    from app.modules.warnings.schemas import AdminWarningOut
    return AdminWarningOut(id=UUID(WID), user_id=UUID(TARGET), title="T title", message=MSG, is_read=False,
                           created_at=datetime.now(timezone.utc))


@pytest.fixture
def stub(monkeypatch):
    import app.modules.warnings.service as svc
    from app.modules.warnings.schemas import WarningOut
    calls = []

    async def issue_warning(admin_id, body):
        calls.append(("issue", admin_id, body))
        return _admin_out()

    async def list_admin_warnings(user_id=None, limit=200):
        calls.append(("list", user_id))
        return []

    async def list_mine(uid):
        calls.append(("mine", uid))
        return []

    async def mark_read(uid, wid):
        calls.append(("read", uid, wid))
        return WarningOut(id=wid, title="T title", message=MSG, is_read=True, created_at=datetime.now(timezone.utc))

    for n, f in [("issue_warning", issue_warning), ("list_admin_warnings", list_admin_warnings),
                 ("list_mine", list_mine), ("mark_read", mark_read)]:
        monkeypatch.setattr(svc, n, f)
    return calls


BODY = {"report_id": REPORT, "user_id": TARGET, "title": "Notice", "message": MSG}


@pytest.mark.parametrize("method,path", [
    ("post", "/api/v1/admin/warnings"), ("get", "/api/v1/admin/warnings"), ("get", f"/api/v1/admin/warnings/{WID}"),
    ("get", "/api/v1/warnings/mine"), ("patch", f"/api/v1/warnings/{WID}/read"),
])
def test_all_endpoints_require_a_login(client, stub, method, path):
    assert getattr(client, method)(path).status_code == 401


@pytest.mark.parametrize("method,path", [
    ("post", "/api/v1/admin/warnings"), ("get", "/api/v1/admin/warnings"), ("get", f"/api/v1/admin/warnings/{WID}"),
])
def test_admin_endpoints_reject_non_admins(client, stub, monkeypatch, method, path):
    _role(monkeypatch, "client")
    kwargs = {"json": BODY} if method == "post" else {}
    assert getattr(client, method)(path, headers=_auth(), **kwargs).status_code == 403
    assert stub == []


def test_issue_uses_the_authenticated_admin_not_a_body_field(client, stub, monkeypatch):
    _role(monkeypatch, "admin")
    r = client.post("/api/v1/admin/warnings", headers=_auth(), json={**BODY, "issued_by": TARGET})
    assert r.status_code == 201
    kind, admin_id, body = stub[0]
    assert str(admin_id) == SUB and not hasattr(body, "issued_by")


@pytest.mark.parametrize("patch", [
    {"report_id": None},                                # neither report nor dispute
    {"dispute_id": WID},                                # both
    {"message": "too short"},
    {"title": "x"},
    {"user_id": "not-a-uuid"},
])
def test_invalid_warnings_are_rejected(client, stub, monkeypatch, patch):
    _role(monkeypatch, "admin")
    r = client.post("/api/v1/admin/warnings", headers=_auth(), json={**BODY, **patch})
    assert r.status_code == 422 and stub == []


def test_recipient_endpoints_are_scoped_to_the_caller(client, stub):
    assert client.get("/api/v1/warnings/mine", headers=_auth()).status_code == 200
    assert client.patch(f"/api/v1/warnings/{WID}/read", headers=_auth()).status_code == 200
    assert [c[1] for c in stub] == [UUID(SUB), UUID(SUB)]


def test_recipient_payload_hides_internal_fields():
    from app.modules.warnings.schemas import WarningOut
    assert not {"admin_note", "issued_by", "user_id", "reporter_name"} & set(WarningOut.model_fields)


def test_migration_makes_warnings_immutable_and_private():
    sql = open("../supabase/migrations/013_user_warnings.sql", encoding="utf-8").read()
    assert "enable row level security" in sql and "revoke all on public.user_warnings from anon, authenticated" in sql
    assert "cannot be edited" in sql and "cannot be marked unread" in sql


def test_schema_trims_and_validates():
    from app.modules.warnings.schemas import WarningCreate
    w = WarningCreate(report_id=UUID(REPORT), user_id=UUID(TARGET), title="  Notice  ", message=f"  {MSG}  ", admin_note="  ")
    assert w.title == "Notice" and w.message == MSG and w.admin_note is None
    with pytest.raises(ValidationError):
        WarningCreate(user_id=UUID(TARGET), title="Notice", message=MSG)
