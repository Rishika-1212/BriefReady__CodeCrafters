import time

import jwt
import pytest
from fastapi.testclient import TestClient

SECRET = "test-jwt-secret-test-jwt-secret-1234567890"
ISS = "http://localhost:54321/auth/v1"
SUB = "6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11"


def token(**over):
    claims = {"sub": SUB, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 600, "email": "a@b.co", "role": "authenticated"}
    claims.update(over)
    key = over.pop("_key", SECRET) if "_key" in over else SECRET
    return jwt.encode({k: v for k, v in claims.items() if k != "_key"}, key, algorithm="HS256")


@pytest.fixture(scope="module")
def client():
    from app.main import create_app
    return TestClient(create_app())


@pytest.mark.parametrize("method,path", [
    ("get", "/api/v1/tickets"), ("post", "/api/v1/tickets"), ("get", "/api/v1/tickets/mine"), ("post", "/api/v1/brief/analyze"),
    ("post", "/api/v1/search/freelancers"), ("get", "/api/v1/servers"),
    ("post", "/api/v1/milestones/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/start"),
    ("post", "/api/v1/milestones/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/review"),
    ("post", "/api/v1/servers/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/reviews"),
    ("get", "/api/v1/admin/disputes"),
])
def test_protected_routes_require_token(client, method, path):
    r = getattr(client, method)(path)
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"


async def test_decode_valid_token():
    from app.core.auth import decode_access_token
    claims = await decode_access_token(token())
    assert claims["sub"] == SUB


@pytest.mark.parametrize("bad", [
    lambda: token(exp=int(time.time()) - 600),            # expired
    lambda: token(aud="anon"),                             # wrong audience
    lambda: token(iss="https://evil.example/auth/v1"),     # wrong issuer
    lambda: jwt.encode({"sub": SUB, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 60}, "wrong-secret-wrong-secret-wrong-secret!", algorithm="HS256"),
    lambda: "not.a.jwt",
])
def test_bad_tokens_rejected_by_endpoint(client, bad):
    r = client.get("/api/v1/tickets/mine", headers={"Authorization": f"Bearer {bad()}"})
    assert r.status_code == 401


def test_alg_none_rejected(client):
    forged = jwt.encode({"sub": SUB, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 60}, key=None, algorithm="none")
    assert client.get("/api/v1/tickets/mine", headers={"Authorization": f"Bearer {forged}"}).status_code == 401


def test_cors_allows_localhost_and_vercel_only(client):
    def preflight(origin):
        return client.options("/api/v1/tickets", headers={"Origin": origin, "Access-Control-Request-Method": "POST"})
    assert preflight("http://localhost:5173").headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert preflight("https://briefready-git-main-acme.vercel.app").headers.get("access-control-allow-origin") == "https://briefready-git-main-acme.vercel.app"
    assert "access-control-allow-origin" not in preflight("https://evil.example.com").headers
    assert "access-control-allow-origin" not in preflight("https://vercel.app.evil.com").headers


def test_guest_and_unverified_email_blocked_from_publishing_and_proposing(client):
    guest_tok = token(is_anonymous=True)
    r_pub = client.post("/api/v1/tickets/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/publish", headers={"Authorization": f"Bearer {guest_tok}"})
    assert r_pub.status_code == 403
    unverified_tok = token(email_verified=False)
    r_prop = client.post(
        "/api/v1/tickets/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/proposals",
        json={"price": 5000, "timeline_days": 7, "note": "hi"},
        headers={"Authorization": f"Bearer {unverified_tok}"},
    )
    assert r_prop.status_code == 403


# --------------------------------------------------------------------------- admin authorization
DISPUTE_ID = "0b6f1c3e-6c2d-4f6c-9a11-3f5a2b7c9d01"


def _stub_profile_role(monkeypatch, role):
    """`require_admin` reads `public.profiles.role`; stub that single lookup."""
    import app.core.auth as auth_mod

    calls = []

    async def fake_fetchval(sql, *args):
        calls.append((sql, args))
        assert "public.profiles" in sql
        return role

    monkeypatch.setattr(auth_mod.db, "fetchval", fake_fetchval)
    return calls


def _stub_dispute_service(monkeypatch):
    from datetime import datetime, timezone
    from uuid import UUID

    import app.modules.tickets.service as svc
    from app.modules.tickets.schemas import DisputeOut

    def dispute(**over):
        base = dict(id=UUID(DISPUTE_ID), ticket_id=UUID(SUB), raised_by=UUID(SUB), reason="Late delivery",
                    status="open", created_at=datetime.now(timezone.utc))
        base.update(over)
        return DisputeOut(**base)

    async def list_disputes(status_=None):
        return [dispute()]

    async def resolve_dispute(dispute_id, admin_id, body):
        return dispute(status="resolved", resolution=body.resolution, resolution_note=body.note, resolved_by=admin_id)

    monkeypatch.setattr(svc, "list_disputes", list_disputes)
    monkeypatch.setattr(svc, "resolve_dispute", resolve_dispute)


def _admin_calls(client, tok):
    h = {"Authorization": f"Bearer {tok}"}
    return (
        client.get("/api/v1/admin/disputes", headers=h),
        client.post(f"/api/v1/admin/disputes/{DISPUTE_ID}/resolve", json={"resolution": "resume", "note": "Back on track"}, headers=h),
    )


@pytest.mark.parametrize("profile_role", ["client", "freelancer", None])
def test_non_admin_profiles_get_403_on_admin_api(client, monkeypatch, profile_role):
    _stub_profile_role(monkeypatch, profile_role)
    _stub_dispute_service(monkeypatch)
    for r in _admin_calls(client, token()):
        assert r.status_code == 403
        assert r.json()["detail"] == "Admin privileges required"


def test_jwt_claims_cannot_forge_admin(client, monkeypatch):
    """Admin-looking JWT claims / user_metadata are ignored; only profiles.role counts."""
    _stub_profile_role(monkeypatch, "client")
    _stub_dispute_service(monkeypatch)
    forged = token(role="admin", user_metadata={"role": "admin"}, app_metadata={"role": "admin"})
    for r in _admin_calls(client, forged):
        assert r.status_code == 403


def test_admin_profile_can_list_and_resolve_disputes(client, monkeypatch):
    calls = _stub_profile_role(monkeypatch, "admin")
    _stub_dispute_service(monkeypatch)
    listed, resolved = _admin_calls(client, token())
    assert listed.status_code == 200 and listed.json()[0]["id"] == DISPUTE_ID
    assert resolved.status_code == 200
    assert resolved.json()["status"] == "resolved" and resolved.json()["resolved_by"] == SUB
    assert all(args == (__import__("uuid").UUID(SUB),) for _, args in calls)


@pytest.mark.parametrize("bad", [
    lambda: token(exp=int(time.time()) - 600),
    lambda: "not.a.jwt",
])
def test_expired_or_invalid_session_gets_401_on_admin_api(client, monkeypatch, bad):
    calls = _stub_profile_role(monkeypatch, "admin")
    for r in _admin_calls(client, bad()):
        assert r.status_code == 401
    assert calls == []  # rejected before any role lookup
