import json

import httpx
import pytest

from app.core import ai_client as ac
from app.core.ai_client import AIEngineError, AIEngineUnavailable, BriefReadyPackageEngine, GeminiEngine, HttpEngine, PackageEngine, UnavailableEngine, build_ai_client
from app.core.config import Settings

BASE = dict(supabase_url="http://x", supabase_secret_key="k", database_url="postgresql://x")


def settings(**kw) -> Settings:
    return Settings(_env_file=None, **{**BASE, **kw})


def gemini(handler, **kw) -> GeminiEngine:
    eng = GeminiEngine(settings(gemini_api_key="key", embedding_dim=4, **kw))
    eng._http = httpx.AsyncClient(base_url=GeminiEngine.BASE, transport=httpx.MockTransport(handler), headers={"x-goog-api-key": "key"})
    return eng


def candidates(text: str) -> dict:
    return {"candidates": [{"content": {"parts": [{"text": text}]}}]}


async def test_gemini_analyze_sends_json_mode_and_parses_fenced_output():
    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["url"], seen["key"], seen["body"] = str(req.url), req.headers["x-goog-api-key"], json.loads(req.content)
        return httpx.Response(200, json=candidates('```json\n{"summary": "s", "items": []}\n```'))

    out = await gemini(handler).analyze_brief("I need a site")
    assert out == {"summary": "s", "items": []}
    assert seen["url"].endswith("/models/gemini-3.5-flash-lite:generateContent") and seen["key"] == "key"
    assert seen["body"]["generationConfig"]["responseMimeType"] == "application/json"
    assert "I need a site" in seen["body"]["contents"][0]["parts"][0]["text"]


async def test_gemini_embedding_is_normalised_and_dimensioned():
    seen = {}

    def handler(req):
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json={"embedding": {"values": [3.0, 4.0, 0.0, 0.0]}})

    vec = await gemini(handler).embed_text("hello", task="query")
    assert vec == pytest.approx([0.6, 0.8, 0.0, 0.0])
    assert seen["body"]["taskType"] == "RETRIEVAL_QUERY" and seen["body"]["outputDimensionality"] == 4


async def test_gemini_retries_on_429_then_succeeds(monkeypatch):
    calls = []

    async def no_sleep(_):
        return None

    monkeypatch.setattr(ac.asyncio, "sleep", no_sleep)

    def handler(req):
        calls.append(1)
        return httpx.Response(429, text="quota") if len(calls) < 3 else httpx.Response(200, json=candidates('{"findings": [{"message_id": "m"}]}'))

    assert await gemini(handler).detect_scope_drift({"confirmed_items": []}, [{"id": "m"}]) == [{"message_id": "m"}]
    assert len(calls) == 3


async def test_gemini_errors_surface_as_ai_engine_error():
    with pytest.raises(AIEngineError):
        await gemini(lambda r: httpx.Response(400, text="bad request")).analyze_brief("x")
    with pytest.raises(AIEngineError):
        await gemini(lambda r: httpx.Response(200, json=candidates("not json at all"))).analyze_brief("x")
    with pytest.raises(AIEngineError):
        await gemini(lambda r: httpx.Response(200, json={"candidates": []})).analyze_brief("x")


async def test_http_engine_contract():
    seen = []

    def handler(req):
        seen.append((req.url.path, json.loads(req.content), req.headers.get("authorization")))
        return httpx.Response(200, json={"embedding": [0.1] * 3} if req.url.path == "/embed" else {"findings": [{"a": 1}]})

    eng = HttpEngine("http://engine", "tok", 5)
    eng._http = httpx.AsyncClient(base_url="http://engine", transport=httpx.MockTransport(handler), headers={"Authorization": "Bearer tok"})
    assert await eng.embed_text("t", "query") == [0.1] * 3
    assert await eng.detect_scope_drift({"b": 1}, [{"id": "m"}]) == [{"a": 1}]
    assert [p for p, *_ in seen] == ["/embed", "/scope/detect"] and seen[0][1] == {"text": "t", "task": "query"} and seen[0][2] == "Bearer tok"


async def test_package_engine_supports_sync_and_async_functions():
    class Mod:
        @staticmethod
        def analyze_brief(text):
            return {"summary": text}

        @staticmethod
        async def embed_text(text, task="document"):
            return [1.0, 0.0]

    eng = PackageEngine(Mod)
    assert await eng.analyze_brief("hi") == {"summary": "hi"} and await eng.embed_text("x", "query") == [1.0, 0.0]
    with pytest.raises(AIEngineError, match="no function"):
        await eng.detect_scope_drift({}, [])


def test_factory_selection(monkeypatch):
    assert isinstance(build_ai_client(settings(ai_engine_mode="http", ai_engine_url="http://e")), HttpEngine)
    assert isinstance(build_ai_client(settings(ai_engine_mode="gemini", gemini_api_key="k")), GeminiEngine)
    assert isinstance(build_ai_client(settings(ai_engine_mode="gemini")), UnavailableEngine)
    assert isinstance(build_ai_client(settings(ai_engine_mode="auto")), BriefReadyPackageEngine)
    # When package import is unavailable, auto falls back to http -> gemini -> unavailable
    orig_import = ac.importlib.import_module
    def no_pkg(name, *a, **kw):
        if name in ("briefready_ai", "ai_engine"):
            raise ImportError(name)
        return orig_import(name, *a, **kw)
    monkeypatch.setattr(ac.importlib, "import_module", no_pkg)
    assert isinstance(build_ai_client(settings(ai_engine_mode="auto", ai_engine_url="http://e")), HttpEngine)
    assert isinstance(build_ai_client(settings(ai_engine_mode="auto", gemini_api_key="k")), GeminiEngine)
    assert isinstance(build_ai_client(settings(ai_engine_mode="auto")), UnavailableEngine)


async def test_unavailable_engine_fails_loudly_not_silently():
    with pytest.raises(AIEngineUnavailable):
        await UnavailableEngine().analyze_brief("x")
