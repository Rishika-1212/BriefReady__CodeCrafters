"""AIEngineClient – the single seam between this backend and `briefready_ai`.

Contract (identical for every transport):

    analyze_brief(raw_request)                               -> brief dict
    update_brief(raw_request, client_reply, previous_brief)  -> brief dict
    embed_text(text, task="document"|"query")                -> list[float]  (len == EMBEDDING_DIM)
    detect_scope_drift(brief, messages)                      -> list[finding dict]
    draft_proposal(brief, **ctx)                             -> proposal draft dict

Transports (AI_ENGINE_MODE):
    package : `import briefready_ai` (installed editable from ./ai_engine)
    http    : POST {AI_ENGINE_URL}/brief/analyze | /brief/update | /embed | /scope/detect | /proposals/draft
    gemini  : direct Gemini REST calls (JSON mode)
    auto    : briefready_ai package -> http -> gemini, first one available.
"""
from __future__ import annotations

import asyncio
import importlib
import inspect
import json
import logging
import math
import re
from abc import ABC, abstractmethod
from typing import Any, Literal, Sequence

import httpx

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)
EmbedTask = Literal["document", "query"]


class AIEngineError(RuntimeError):
    """The engine failed or returned something unusable (-> HTTP 502)."""


class AIEngineUnavailable(AIEngineError):
    """No engine is configured (-> HTTP 503)."""


class AIEngineClient(ABC):
    @abstractmethod
    async def analyze_brief(self, raw_request: str) -> dict[str, Any]: ...

    @abstractmethod
    async def update_brief(
        self, raw_request: str, client_reply: str, previous_brief: dict[str, Any] | None
    ) -> dict[str, Any]: ...

    @abstractmethod
    async def embed_text(self, text: str, task: EmbedTask = "document") -> list[float]: ...

    @abstractmethod
    async def detect_scope_drift(self, brief: dict[str, Any], messages: list[dict[str, Any]]) -> list[dict[str, Any]]: ...

    async def draft_proposal(
        self,
        brief: dict[str, Any],
        *,
        title: str = "",
        budget_min: float | None = None,
        budget_max: float | None = None,
        freelancer_headline: str = "",
        freelancer_skills: Sequence[str] = (),
    ) -> dict[str, Any]:
        """Default deterministic proposal draft (quoting confirmed items only, TBC as assumptions)."""
        return _deterministic_proposal_draft(
            brief, title=title, budget_min=budget_min, budget_max=budget_max
        )

    async def aclose(self) -> None:
        return None


# ----------------------------------------------------------------------------- helpers
def to_vector_literal(vec: Sequence[float]) -> str:
    """pgvector text literal, e.g. '[0.1,0.2]' – cast with `$n::text::vector` in SQL."""
    return "[" + ",".join(f"{float(x):.7g}" for x in vec) + "]"


def validate_embedding(vec: Sequence[float], dim: int | None = None) -> list[float]:
    dim = dim or get_settings().embedding_dim
    if len(vec) != dim:
        raise AIEngineError(f"embedding has {len(vec)} dims, expected {dim}")
    if any(not math.isfinite(float(x)) for x in vec):
        raise AIEngineError("embedding contains NaN/inf")
    return [float(x) for x in vec]


def _l2_normalize(vec: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in vec)) or 1.0
    return [x / n for x in vec]


def _parse_json_loose(text: str) -> Any:
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t, flags=re.IGNORECASE)
    try:
        return json.loads(t)
    except json.JSONDecodeError as exc:
        raise AIEngineError(f"engine returned invalid JSON: {exc}") from exc


def _split_confirmed_tbc(brief: dict[str, Any]) -> tuple[list[str], list[str]]:
    confirmed, tbc = [], []
    for item in brief.get("items", []):
        txt = str(item.get("text") or item.get("title") or item.get("label") or "").strip()
        if not txt:
            continue
        st = str(item.get("status") or "tbc").lower()
        if st in ("confirmed", "change_request"):
            confirmed.append(txt)
        else:
            tbc.append(txt)
    return confirmed, tbc


def _deterministic_proposal_draft(
    brief: dict[str, Any],
    *,
    title: str = "",
    budget_min: float | None = None,
    budget_max: float | None = None,
) -> dict[str, Any]:
    confirmed, tbc = _split_confirmed_tbc(brief)
    total = len(confirmed) + len(tbc)
    tbc_factor = round(len(tbc) / total, 3) if total > 0 else 0.0
    lo = float(budget_min) if budget_min and budget_min > 0 else 15000.0
    hi = float(budget_max) if budget_max and budget_max >= lo else max(lo, 30000.0)
    share = (len(confirmed) / total) if total > 0 else 0.7
    price = max(1000.0, round((lo + (hi - lo) * max(0.25, share)) / 500.0) * 500.0)
    days = max(7, min(180, 7 + len(confirmed) * 4))
    assumptions = [f"TBC (excluded from base quote until confirmed): {t}" for t in tbc]
    conf_lines = "\n".join(f"- {c}" for c in confirmed) or "- Confirmed scope items in the brief"
    assump_lines = "\n".join(f"- {a}" for a in assumptions) or "- None; all requirements are confirmed."
    note = (
        f"Proposal for {title or brief.get('title') or 'Project'} (quoting confirmed scope only):\n"
        f"{conf_lines}\n\n"
        f"Assumptions & TBC items (scoped separately upon confirmation):\n"
        f"{assump_lines}"
    )
    return {
        "suggested_price": price,
        "suggested_timeline_days": days,
        "proposal_note": note,
        "confirmed_scope_summary": confirmed,
        "assumptions": assumptions,
        "tbc_items": tbc,
        "tbc_factor": tbc_factor,
        "degraded": True,
    }


def _brief_output_to_dict(out: Any) -> dict[str, Any]:
    """Convert `briefready_ai.BriefOutput` to the unified backend `BriefDocument` dict."""
    dumped = out.model_dump(mode="json")
    segments = dumped.get("source_segments") or []

    def _span_for(ev_span: dict[str, Any] | None) -> dict[str, int] | None:
        if not ev_span:
            return None
        s_char = int(ev_span["start_char"])
        e_char = int(ev_span["end_char"])
        for seg in segments:
            if seg["start_char"] <= s_char <= seg["end_char"]:
                return {
                    "doc": int(seg["index"]),
                    "start": max(0, s_char - int(seg["start_char"])),
                    "end": max(0, e_char - int(seg["start_char"])),
                }
        return {"doc": 0, "start": s_char, "end": e_char}

    items: list[dict[str, Any]] = []
    for bucket, backend_status in (("confirmed", "confirmed"), ("unclear", "tbc"), ("missing", "tbc")):
        for item in dumped.get(bucket, []):
            items.append({
                "id": item["id"],
                "key": item.get("checklist_key") or item["id"],
                "text": item["label"],
                "title": item["label"],
                "detail": item.get("description") or "",
                "status": backend_status,
                "ui_status": bucket,
                "category": item.get("category") or "other",
                "source_quote": item.get("evidence_quote"),
                "quote": item.get("evidence_quote"),
                "span": _span_for(item.get("evidence_span")),
                "reason": item.get("reason"),
                "vague_terms": item.get("vague_terms") or [],
            })

    deliverables = [
        {"id": f"dl_{i['id']}", "title": i["title"], "done": False, "source_item_id": i["id"], "is_change_request": False}
        for i in items
        if i["status"] == "confirmed"
    ]
    questions = [q["question"] for q in dumped.get("clarification_questions", [])]
    entities = dumped.get("entities") or []
    money_vals = []
    for ent in entities:
        if ent.get("label") == "MONEY":
            ent_text = str(ent.get("text", ""))
            m_amt = re.search(r"(\d[\d,]*(?:\.\d+)?)\s*(k|hazar|hazaar|lakhs?|lacs?|crores?|cr|million|mn)?\b", ent_text, re.IGNORECASE)
            if m_amt:
                val = float(m_amt.group(1).replace(",", ""))
                unit = (m_amt.group(2) or "").lower()
                if unit in ("lakh", "lakhs", "lac", "lacs"):
                    val *= 100_000
                elif unit in ("crore", "crores", "cr"):
                    val *= 10_000_000
                elif unit in ("million", "mn"):
                    val *= 1_000_000
                elif unit in ("k", "hazar", "hazaar"):
                    val *= 1_000
                money_vals.append(val)

    return {
        "title": dumped.get("title") or "Untitled project",
        "summary": dumped.get("summary") or "",
        "items": items,
        "deliverables": deliverables,
        "questions": questions,
        "clarification_questions": dumped.get("clarification_questions") or [],
        "skills": [s.lower() for s in dumped.get("skills", [])],
        "budget_min": min(money_vals) if money_vals else None,
        "budget_max": max(money_vals) if money_vals else None,
        "deadline": None,
        "readiness_score": round(float((dumped.get("readiness") or {}).get("total_score", 0))),
        "vague_flags": dumped.get("vague_flags") or [],
        "audit_flags": dumped.get("audit_flags") or [],
        "degraded": bool(dumped.get("degraded", False)),
        "engine_output": dumped,
    }


# ----------------------------------------------------------------------------- package transport
class BriefReadyPackageEngine(AIEngineClient):
    """Direct adapter for the editable `briefready_ai` package (`ai_engine/`)."""

    def __init__(self, module: Any, settings: Settings | None = None) -> None:
        self._m = module
        self._s = settings or get_settings()

    def _gemini_client(self):
        return self._m.GeminiClient(
            self._m.GeminiSettings(
                api_key=self._s.gemini_api_key,
                extraction_model=self._s.gemini_model,
                embedding_model=self._s.gemini_embedding_model,
                embedding_dimensions=self._s.embedding_dim,
            )
        )

    async def analyze_brief(self, raw_request: str) -> dict[str, Any]:
        out = await asyncio.to_thread(self._m.analyze_request, raw_request, gemini=self._gemini_client())
        return _brief_output_to_dict(out)

    async def update_brief(
        self, raw_request: str, client_reply: str, previous_brief: dict[str, Any] | None
    ) -> dict[str, Any]:
        g = self._gemini_client()
        prev_raw = (previous_brief or {}).get("engine_output") if isinstance(previous_brief, dict) else None
        if prev_raw:
            out = await asyncio.to_thread(self._m.update_with_reply, prev_raw, client_reply, gemini=g)
        else:
            combined = raw_request if not client_reply else f"{raw_request}\n\n{client_reply}"
            out = await asyncio.to_thread(self._m.analyze_request, combined, gemini=g)
        return _brief_output_to_dict(out)

    async def embed_text(self, text: str, task: EmbedTask = "document") -> list[float]:
        task_type = "RETRIEVAL_QUERY" if task == "query" else "RETRIEVAL_DOCUMENT"
        try:
            return await asyncio.to_thread(
                self._m.embed_text, text, task_type=task_type, client=self._gemini_client()
            )
        except Exception as exc:  # noqa: BLE001
            raise AIEngineError(f"briefready_ai.embed_text failed: {exc}") from exc

    async def detect_scope_drift(self, brief: dict[str, Any], messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not messages:
            return []
        from briefready_ai.schemas import (
            BriefOutput,
            ChatMessage,
            ProjectArchetype,
            ReadinessBand,
            ReadinessBreakdown,
            RequirementCategory,
            RequirementItem,
            RequirementStatus,
        )

        if isinstance(brief.get("engine_output"), dict):
            brief_obj = BriefOutput.model_validate(brief["engine_output"])
        else:
            confirmed = [
                RequirementItem(
                    id=str(i.get("id", f"c{idx}")),
                    label=str(i.get("text") or ""),
                    description=str(i.get("text") or ""),
                    category=RequirementCategory.CORE_SCOPE,
                    status=RequirementStatus.CONFIRMED,
                )
                for idx, i in enumerate(brief.get("confirmed_items", []))
            ]
            unclear = [
                RequirementItem(
                    id=str(i.get("id", f"t{idx}")),
                    label=str(i.get("text") or ""),
                    description=str(i.get("text") or ""),
                    category=RequirementCategory.CORE_SCOPE,
                    status=RequirementStatus.UNCLEAR,
                )
                for idx, i in enumerate(brief.get("tbc_items", []))
            ]
            brief_obj = BriefOutput(
                source_text=str(brief.get("summary") or ""),
                title="Project",
                summary=str(brief.get("summary") or ""),
                archetype=ProjectArchetype.OTHER,
                confirmed=confirmed,
                unclear=unclear,
                readiness=ReadinessBreakdown(total_score=0, band=ReadinessBand.NOT_READY, categories=[]),
            )
        chat_msgs = [
            ChatMessage(sender=str(m.get("author_role") or m.get("sender") or "member"), text=str(m.get("content") or m.get("text") or ""))
            for m in messages
        ]
        res = await asyncio.to_thread(self._m.detect_scope_change, brief_obj, chat_msgs, gemini=self._gemini_client())
        findings: list[dict[str, Any]] = []
        for sf in res.scope_flags:
            if 0 <= sf.message_index < len(messages):
                findings.append({
                    "message_id": str(messages[sf.message_index].get("id", "")),
                    "quote": sf.trigger_quote,
                    "reason": sf.reasoning or sf.change_type.value,
                    "explanation": sf.reasoning or sf.summary,
                    "change_type": sf.change_type.value,
                    "proposed_item": sf.summary,
                    "resolves_tbc_item_id": None,
                    "adds_new_scope": True,
                })
        return findings

    async def draft_proposal(
        self,
        brief: dict[str, Any],
        *,
        title: str = "",
        budget_min: float | None = None,
        budget_max: float | None = None,
        freelancer_headline: str = "",
        freelancer_skills: Sequence[str] = (),
    ) -> dict[str, Any]:
        brief_arg = brief.get("engine_output") if isinstance(brief.get("engine_output"), dict) else brief
        out = await asyncio.to_thread(
            self._m.draft_proposal,
            brief_arg,
            title=title,
            budget_min=budget_min,
            budget_max=budget_max,
            freelancer_headline=freelancer_headline,
            freelancer_skills=list(freelancer_skills),
            gemini=self._gemini_client(),
        )
        return out.model_dump(mode="json")


class PackageEngine(AIEngineClient):
    """Generic duck-typed module wrapper (used in unit tests and custom plugins)."""

    def __init__(self, module: Any) -> None:
        self._m = module

    async def _call(self, name: str, *args: Any, **kwargs: Any) -> Any:
        fn = getattr(self._m, name, None)
        if fn is None:
            raise AIEngineError(f"ai_engine package has no function `{name}`")
        try:
            if inspect.iscoroutinefunction(fn):
                return await fn(*args, **kwargs)
            res = await asyncio.to_thread(fn, *args, **kwargs)
            return await res if inspect.isawaitable(res) else res
        except AIEngineError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise AIEngineError(f"ai_engine.{name} failed: {exc}") from exc

    async def analyze_brief(self, raw_request):
        return await self._call("analyze_brief", raw_request)

    async def update_brief(self, raw_request, client_reply, previous_brief):
        return await self._call("update_brief", raw_request, client_reply, previous_brief)

    async def embed_text(self, text, task="document"):
        return await self._call("embed_text", text, task=task)

    async def detect_scope_drift(self, brief, messages):
        return await self._call("detect_scope_drift", brief, messages)


# ----------------------------------------------------------------------------- http transport
class HttpEngine(AIEngineClient):
    def __init__(self, base_url: str, api_key: str | None, timeout: float) -> None:
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self._http = httpx.AsyncClient(base_url=base_url.rstrip("/"), headers=headers, timeout=timeout)

    async def _post(self, path: str, body: dict[str, Any]) -> Any:
        last: Exception | None = None
        for attempt in range(3):
            try:
                r = await self._http.post(path, json=body)
                if r.status_code in (429, 500, 502, 503, 504):
                    last = httpx.HTTPStatusError(f"HTTP {r.status_code}", request=r.request, response=r)
                    await asyncio.sleep(0.5 * 2**attempt)
                    continue
                r.raise_for_status()
                return r.json()
            except httpx.TransportError as exc:
                last = exc
                await asyncio.sleep(0.5 * 2**attempt)
            except httpx.HTTPStatusError as exc:
                raise AIEngineError(f"AI engine HTTP {exc.response.status_code} on {path}") from exc
        raise AIEngineError(f"AI engine request to {path} failed: {last}") from last

    async def analyze_brief(self, raw_request):
        return await self._post("/brief/analyze", {"raw_request": raw_request})

    async def update_brief(self, raw_request, client_reply, previous_brief):
        return await self._post("/brief/update", {"raw_request": raw_request, "client_reply": client_reply, "previous_brief": previous_brief})

    async def embed_text(self, text, task="document"):
        return (await self._post("/embed", {"text": text, "task": task}))["embedding"]

    async def detect_scope_drift(self, brief, messages):
        return (await self._post("/scope/detect", {"brief": brief, "messages": messages})).get("findings", [])

    async def aclose(self) -> None:
        await self._http.aclose()


# ----------------------------------------------------------------------------- gemini REST transport
_BRIEF_SCHEMA = """Return ONLY a JSON object with exactly these keys:
{
  "summary": "neutral summary of the project, max 400 chars",
  "items": [{"id": "i1", "text": "ONE atomic requirement or deliverable", "status": "confirmed" | "tbc",
             "category": "scope|design|tech|content|timeline|budget|other", "source_quote": "verbatim client words or null"}],
  "questions": ["one concrete clarifying question per tbc item"],
  "skills": ["lowercase skill names a freelancer needs"],
  "budget_min": number or null, "budget_max": number or null, "deadline": "YYYY-MM-DD" or null,
  "readiness_score": integer 0-100
}
Rules: never invent requirements. status="confirmed" ONLY when the client explicitly stated it.
status="tbc" for anything ambiguous or missing that a freelancer would need to price/start the work.
readiness_score reflects how much of the brief is confirmed and unambiguous."""

_BRIEF_SYSTEM = "You are BriefReady's requirements analyst. Turn a messy client request for freelance work into a precise, structured brief.\n" + _BRIEF_SCHEMA

_UPDATE_SYSTEM = (
    "You are BriefReady's requirements analyst. You get the original client request, the previous structured brief "
    "(may be null) and the client's follow-up reply. Update the brief: convert answered 'tbc' items to 'confirmed' using the "
    "reply, keep existing item ids stable, add new items for new information, keep unanswered items as 'tbc', and recompute "
    "questions and readiness_score.\n" + _BRIEF_SCHEMA
)

_SCOPE_SYSTEM = """You detect SCOPE DRIFT in a freelance project chat. You receive:
- confirmed_items: the agreed scope; tbc_items: items still to be confirmed; messages: [{id, author_role, content}].
Flag a message ONLY if it asks for or introduces NEW work/deliverables/features not covered by confirmed_items.
Do NOT flag: clarifications of confirmed items, bug reports on agreed work, small talk, or messages that merely RESOLVE a tbc item
(set resolves_tbc_item_id to that item's id and adds_new_scope=false). If a message resolves a tbc item AND also adds unrequested work, set adds_new_scope=true.
Return ONLY JSON: {"findings":[{"message_id":"<id from input>","quote":"<EXACT verbatim substring of that message>",
"reason":"why this is new scope","proposed_item":"requirement text to add to the brief","resolves_tbc_item_id":null,"adds_new_scope":true}]}
The quote MUST be copied character-for-character from the message. Return {"findings":[]} when nothing qualifies."""

_PROPOSAL_SYSTEM = """You are BriefReady's Proposal Copilot. Quote price and timeline ONLY for confirmed items.
List every TBC item explicitly in `assumptions` as excluded/assumed until confirmed.
Return ONLY JSON: {
  "suggested_price": number,
  "suggested_timeline_days": integer,
  "proposal_note": "client-facing proposal text",
  "confirmed_scope_summary": ["..."],
  "assumptions": ["..."]
}"""


class GeminiEngine(AIEngineClient):
    BASE = "https://generativelanguage.googleapis.com/v1beta"

    def __init__(self, settings: Settings) -> None:
        if not settings.gemini_api_key:
            raise AIEngineUnavailable("GEMINI_API_KEY is not set")
        self._s = settings
        self._http = httpx.AsyncClient(
            base_url=self.BASE, timeout=settings.ai_engine_timeout_s, headers={"x-goog-api-key": settings.gemini_api_key}
        )

    async def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        last: Exception | None = None
        for attempt in range(4):
            try:
                r = await self._http.post(path, json=body)
                if r.status_code in (429, 500, 503):
                    last = AIEngineError(f"gemini {r.status_code}: {r.text[:200]}")
                    await asyncio.sleep(1.0 * 2**attempt)
                    continue
                r.raise_for_status()
                return r.json()
            except httpx.TransportError as exc:
                last = exc
                await asyncio.sleep(0.5 * 2**attempt)
            except httpx.HTTPStatusError as exc:
                raise AIEngineError(f"gemini error {exc.response.status_code}: {exc.response.text[:300]}") from exc
        raise AIEngineError(f"gemini request failed after retries: {last}") from last

    async def _generate_json(self, system: str, user: str) -> Any:
        data = await self._post(
            f"/models/{self._s.gemini_model}:generateContent",
            {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [{"role": "user", "parts": [{"text": user}]}],
                "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
            },
        )
        try:
            text = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"])
        except (KeyError, IndexError, TypeError) as exc:
            raise AIEngineError(f"unexpected gemini response shape: {str(data)[:200]}") from exc
        return _parse_json_loose(text)

    async def analyze_brief(self, raw_request):
        out = await self._generate_json(_BRIEF_SYSTEM, f"CLIENT REQUEST:\n{raw_request}")
        if not isinstance(out, dict):
            raise AIEngineError("brief must be a JSON object")
        return out

    async def update_brief(self, raw_request, client_reply, previous_brief):
        user = json.dumps({"original_request": raw_request, "previous_brief": previous_brief, "client_reply": client_reply}, ensure_ascii=False)
        out = await self._generate_json(_UPDATE_SYSTEM, user)
        if not isinstance(out, dict):
            raise AIEngineError("brief must be a JSON object")
        return out

    async def embed_text(self, text, task="document"):
        data = await self._post(
            f"/models/{self._s.gemini_embedding_model}:embedContent",
            {
                "content": {"parts": [{"text": text[:8000]}]},
                "taskType": "RETRIEVAL_QUERY" if task == "query" else "RETRIEVAL_DOCUMENT",
                "outputDimensionality": self._s.embedding_dim,
            },
        )
        try:
            return _l2_normalize([float(x) for x in data["embedding"]["values"]])
        except (KeyError, TypeError) as exc:
            raise AIEngineError("unexpected gemini embedding response") from exc

    async def detect_scope_drift(self, brief, messages):
        out = await self._generate_json(_SCOPE_SYSTEM, json.dumps({**brief, "messages": messages}, ensure_ascii=False))
        findings = out.get("findings", []) if isinstance(out, dict) else out
        return findings if isinstance(findings, list) else []

    async def draft_proposal(
        self,
        brief: dict[str, Any],
        *,
        title: str = "",
        budget_min: float | None = None,
        budget_max: float | None = None,
        freelancer_headline: str = "",
        freelancer_skills: Sequence[str] = (),
    ) -> dict[str, Any]:
        confirmed, tbc = _split_confirmed_tbc(brief)
        total = len(confirmed) + len(tbc)
        tbc_factor = round(len(tbc) / total, 3) if total > 0 else 0.0
        payload = {
            "title": title,
            "summary": brief.get("summary", ""),
            "confirmed_items": confirmed,
            "tbc_items": tbc,
            "budget_min": budget_min,
            "budget_max": budget_max,
            "freelancer_headline": freelancer_headline,
            "freelancer_skills": list(freelancer_skills),
        }
        out = await self._generate_json(_PROPOSAL_SYSTEM, json.dumps(payload, ensure_ascii=False))
        if not isinstance(out, dict):
            return _deterministic_proposal_draft(brief, title=title, budget_min=budget_min, budget_max=budget_max)
        return {
            "suggested_price": float(out.get("suggested_price") or 15000),
            "suggested_timeline_days": int(out.get("suggested_timeline_days") or 14),
            "proposal_note": str(out.get("proposal_note") or ""),
            "confirmed_scope_summary": list(out.get("confirmed_scope_summary") or confirmed),
            "assumptions": list(out.get("assumptions") or [f"TBC: {t}" for t in tbc]),
            "tbc_items": tbc,
            "tbc_factor": tbc_factor,
            "degraded": False,
        }

    async def aclose(self) -> None:
        await self._http.aclose()


class UnavailableEngine(AIEngineClient):
    """Placeholder when nothing is configured: every call fails with a clear 503 (no silent fakes)."""

    async def _fail(self, *_: Any, **__: Any):
        raise AIEngineUnavailable("No AI engine configured: install `briefready_ai`, or set AI_ENGINE_URL, or GEMINI_API_KEY")

    analyze_brief = update_brief = embed_text = detect_scope_drift = _fail  # type: ignore[assignment]


# ----------------------------------------------------------------------------- factory
def build_ai_client(settings: Settings | None = None) -> AIEngineClient:
    s = settings or get_settings()
    mode = s.ai_engine_mode

    def _package() -> AIEngineClient:
        try:
            return BriefReadyPackageEngine(importlib.import_module("briefready_ai"), s)
        except ImportError:
            return PackageEngine(importlib.import_module("ai_engine"))

    if mode == "package":
        try:
            return _package()
        except ImportError:
            return UnavailableEngine()
    if mode == "http":
        if not s.ai_engine_url:
            return UnavailableEngine()
        return HttpEngine(s.ai_engine_url, s.ai_engine_api_key, s.ai_engine_timeout_s)
    if mode == "gemini":
        return GeminiEngine(s) if s.gemini_api_key else UnavailableEngine()
    # auto
    try:
        return _package()
    except ImportError:
        pass
    if s.ai_engine_url:
        return HttpEngine(s.ai_engine_url, s.ai_engine_api_key, s.ai_engine_timeout_s)
    if s.gemini_api_key:
        return GeminiEngine(s)
    return UnavailableEngine()


_client: AIEngineClient | None = None


def get_ai_client() -> AIEngineClient:
    global _client
    if _client is None:
        _client = build_ai_client()
    return _client


def set_ai_client(client: AIEngineClient | None) -> None:
    """Override (tests / custom wiring)."""
    global _client
    _client = client
