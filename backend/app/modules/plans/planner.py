"""Pure project-planning logic (no I/O). Mirrors frontend/src/lib/planner.ts: keep the two in sync.

Everything is plain dicts so it can be stored as jsonb and sent to the browser unchanged.
"""
from __future__ import annotations

import math
import re
import uuid
from datetime import date, timedelta
from typing import Any

HOURLY_RATE = 800  # INR per hour
HOURS_PER_MONTH = 120
MAX_MONTHS = 12


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


def _round_to(n: float, step: int) -> int:
    return int(round(n / step) * step)


def _status(item: dict[str, Any]) -> str:
    """confirmed | unclear | missing (same rule as tickets.service._brief_counts)."""
    st = str(item.get("status", "tbc")).lower()
    ui = str(item.get("ui_status", "")).lower()
    if st in ("confirmed", "change_request") or ui == "confirmed":
        return "confirmed"
    if ui == "missing" or st == "missing":
        return "missing"
    return "unclear"


def _title(item: dict[str, Any]) -> str:
    return str(item.get("title") or item.get("text") or item.get("label") or "Requirement")


def _detail(item: dict[str, Any]) -> str:
    return str(item.get("detail") or item.get("description") or item.get("reason") or item.get("question") or "")


def _effort(item: dict[str, Any] | None) -> int:
    try:
        return max(1, min(5, int(float((item or {}).get("effort") or 1))))
    except (TypeError, ValueError):
        return 1


# --------------------------------------------------------------------------- summary
def build_summary(brief: dict[str, Any], title: str = "") -> dict[str, Any]:
    items = [i for i in (brief.get("items") or []) if isinstance(i, dict)]
    buckets: dict[str, list[dict[str, str]]] = {"confirmed": [], "unclear": [], "missing": []}
    for i in items:
        buckets[_status(i)].append({"id": str(i.get("id", "")), "title": _title(i), "detail": _detail(i)})
    deliverables = [
        {"id": str(d.get("id", "")), "title": str(d.get("title", "Deliverable")), "detail": str(d.get("description") or "")}
        for d in (brief.get("deliverables") or []) if isinstance(d, dict)
    ]
    tbc = len(buckets["unclear"]) + len(buckets["missing"])
    headline = str(brief.get("summary") or "").strip() or (
        f"{title or 'Project'}: {len(buckets['confirmed'])} confirmed requirement(s), {tbc} still to clarify, "
        f"{len(deliverables)} deliverable(s)."
    )
    return {"headline": headline, **buckets, "deliverables": deliverables}


def unresolved_count(summary: dict[str, Any]) -> int:
    return len(summary.get("unclear") or []) + len(summary.get("missing") or [])


# --------------------------------------------------------------------------- cost
def estimate_cost(months: list[dict[str, Any]], unresolved: int) -> dict[str, Any]:
    per_month = []
    for m in months:
        hours = sum(int(t.get("hours") or 0) for t in m.get("tasks", []))
        per_month.append({"month": m["month"], "hours": hours, "amount": hours * HOURLY_RATE})
    hours = sum(p["hours"] for p in per_month)
    subtotal = hours * HOURLY_RATE
    pct = min(25, max(0, unresolved) * 5)
    contingency = round(subtotal * pct / 100)
    return {
        "hourly_rate": HOURLY_RATE, "hours": hours, "subtotal": subtotal, "contingency_pct": pct,
        "contingency": contingency, "total": _round_to(subtotal + contingency, 500), "per_month": per_month,
    }


# --------------------------------------------------------------------------- plan
def _month_dates(start: date, month: int) -> tuple[str, str]:
    return (start + timedelta(days=(month - 1) * 30)).isoformat(), (start + timedelta(days=month * 30 - 1)).isoformat()


def generate_plan(brief: dict[str, Any], timeline_days: int | None = None, start: date | None = None) -> dict[str, Any]:
    start = start or date.today()
    items = [i for i in (brief.get("items") or []) if isinstance(i, dict)]
    by_id = {str(i.get("id")): i for i in items}
    unresolved = [i for i in items if _status(i) != "confirmed"]

    setup = {"title": "Kickoff, requirement sign-off and project setup", "hours": 12}
    clarify = [{"title": f"Clarify with client: {_title(i)}", "hours": 2} for i in unresolved[:6]]
    deliverables = [d for d in (brief.get("deliverables") or []) if isinstance(d, dict)]
    if deliverables:
        work = [
            {"title": str(d.get("title", "Deliverable")), "hours": 10 + 10 * _effort(by_id.get(str(d.get("source_item_id")))),
             "deliverable_id": str(d.get("id"))}
            for d in deliverables
        ]
    else:
        work = [{"title": _title(i), "hours": 10 + 10 * _effort(i), "deliverable_id": str(i.get("id"))}
                for i in items if _status(i) == "confirmed"]
    qa = {"title": "QA, bug fixing and handover", "hours": 16}

    body = [setup, *clarify, *work]
    total = sum(t["hours"] for t in body) + qa["hours"]
    count = math.ceil(timeline_days / 30) if timeline_days else math.ceil(total / HOURS_PER_MONTH)
    count = max(1, min(MAX_MONTHS, count, len(body) + 1))

    buckets: list[list[dict[str, Any]]] = [[] for _ in range(count)]
    target = total / count
    m, acc = 0, 0
    for t in body:
        if m < count - 1 and acc >= target * (m + 1) - t["hours"] / 2 and buckets[m]:
            m += 1
        buckets[m].append(t)
        acc += t["hours"]
    buckets[count - 1].append(qa)

    months: list[dict[str, Any]] = []
    for idx, tasks in enumerate(buckets):
        month = idx + 1
        s, e = _month_dates(start, month)
        with_deliverable = [t for t in tasks if t.get("deliverable_id")]
        slots = len(with_deliverable) + (1 if month == count else 0)
        milestones = [
            {"id": _id("pm"), "title": t["title"], "deliverable_id": t["deliverable_id"],
             "due_date": (date.fromisoformat(s) + timedelta(days=round((k + 1) / slots * 28))).isoformat()}
            for k, t in enumerate(with_deliverable)
        ]
        if month == count:
            milestones.append({"id": _id("pm"), "title": "Final handover", "deliverable_id": None, "due_date": e})
        first = (with_deliverable or tasks or [{"title": "Planning"}])[0]
        months.append({
            "month": month,
            "title": "Foundation" if month == 1 else ("Delivery & handover" if month == count else f"Build phase {month - 1}"),
            "focus": first["title"], "start_date": s, "end_date": e,
            "tasks": [{"id": _id("pt"), "title": t["title"], "hours": t["hours"]} for t in tasks],
            "milestones": milestones,
        })
    return {"months": months, "cost": estimate_cost(months, len(unresolved))}


def baseline_of(months: list[dict[str, Any]]) -> list[list[list[Any]]]:
    return [[[str(t.get("title", "")).strip(), int(t.get("hours") or 0)] for t in m.get("tasks", [])] for m in months]


def plan_differs(months: list[dict[str, Any]], baseline: dict[str, Any]) -> bool:
    return baseline_of(months) != baseline.get("months")


def normalize_months(months: list[dict[str, Any]], start: date | None = None) -> list[dict[str, Any]]:
    first = date.fromisoformat(months[0]["start_date"]) if months and months[0].get("start_date") else (start or date.today())
    out = []
    for idx, m in enumerate(months):
        s, e = _month_dates(first, idx + 1)
        milestones = [ms if s <= str(ms.get("due_date", "")) <= e else {**ms, "due_date": e} for ms in m.get("milestones", [])]
        out.append({**m, "month": idx + 1, "start_date": s, "end_date": e, "milestones": milestones})
    return out


# --------------------------------------------------------------------------- build assets
_INTEGRATIONS = [
    (r"\b(stripe|razorpay|payment|checkout|upi)\b", "Payment gateway"), (r"\b(sms|otp|twilio)\b", "SMS / OTP provider"),
    (r"\b(email|mail|newsletter|reminder)s?\b", "Email service"), (r"\b(google|oauth|sso)\b", "Google sign-in"),
    (r"\b(shiprocket|courier|shipping)\b", "Courier API"), (r"\b(maps?|location|geo)\b", "Maps API"),
    (r"\b(gst|invoice|invoicing)\b", "Invoice generator"), (r"\b(analytics|reports?|dashboard)\b", "Analytics store"),
]
_STACKS = [
    (r"next\.?js", "Next.js"), (r"\breact\b", "React"), (r"flutter", "Flutter"), (r"react native", "React Native"),
    (r"webflow", "Webflow"), (r"node", "Node.js"), (r"python|django|fastapi|flask", "Python API"),
    (r"supabase", "Supabase"), (r"firebase", "Firebase"), (r"postgres", "PostgreSQL"),
]


def _corpus(brief: dict[str, Any], title: str) -> str:
    items = " ".join(f"{_title(i)} {_detail(i)}" for i in (brief.get("items") or []) if isinstance(i, dict))
    return f"{title} {brief.get('original_text', '')} {items}"


def _stack(text: str) -> dict[str, str]:
    found = [n for pat, n in _STACKS if re.search(pat, text, re.I)]
    pick = lambda options, default: next((n for n in found if n in options), default)  # noqa: E731
    return {
        "frontend": pick({"Next.js", "React", "Flutter", "React Native", "Webflow"}, "Web app (React)"),
        "backend": pick({"Node.js", "Python API", "Supabase", "Firebase"}, "REST API"),
        "data": pick({"PostgreSQL", "Supabase", "Firebase"}, "Database"),
    }


def build_diagrams(brief: dict[str, Any], title: str, months: list[dict[str, Any]]) -> list[dict[str, Any]]:
    text = _corpus(brief, title)
    stack = _stack(text)
    integrations = [n for pat, n in _INTEGRATIONS if re.search(pat, text, re.I)][:4]
    arch_nodes = [
        {"id": "users", "label": "Users", "layer": 0}, {"id": "web", "label": stack["frontend"], "layer": 1},
        {"id": "api", "label": stack["backend"], "layer": 2}, {"id": "db", "label": stack["data"], "layer": 3},
        *[{"id": f"int{i}", "label": n, "layer": 3} for i, n in enumerate(integrations)],
    ]
    arch_edges = [
        {"from": "users", "to": "web", "label": "uses"}, {"from": "web", "to": "api", "label": "requests"},
        {"from": "api", "to": "db", "label": "reads / writes"}, *[{"from": "api", "to": f"int{i}"} for i in range(len(integrations))],
    ]
    road_nodes: list[dict[str, Any]] = [{"id": "start", "label": "Kickoff", "layer": 0}]
    for m in months:
        for ms in (m.get("milestones") or [{"id": f"m{m['month']}", "title": m.get("title", "")}]):
            label = str(ms.get("title", ""))
            road_nodes.append({"id": f"n_{ms['id']}", "label": label if len(label) <= 34 else label[:32] + "…", "layer": m["month"]})
    first_of: dict[int, str] = {}
    for n in road_nodes:
        first_of.setdefault(n["layer"], n["id"])
    road_edges = [{"from": first_of[n["layer"] - 1], "to": n["id"]} for n in road_nodes if n["layer"] >= 1 and (n["layer"] - 1) in first_of]
    return [
        {"id": "architecture", "title": "System architecture",
         "description": "How the main parts talk to each other, inferred from the confirmed requirements.",
         "nodes": arch_nodes, "edges": arch_edges},
        {"id": "roadmap", "title": "Delivery roadmap", "description": "Month by month milestones from the approved plan.",
         "nodes": road_nodes, "edges": road_edges},
    ]


def build_prototype(brief: dict[str, Any], title: str) -> dict[str, Any]:
    items = [i for i in (brief.get("items") or []) if isinstance(i, dict)]
    deliverables = [str(d.get("title")) for d in (brief.get("deliverables") or []) if isinstance(d, dict)]
    confirmed = [_title(i).lower() for i in items if _status(i) == "confirmed"]
    screens = (deliverables or [_title(i) for i in items if _status(i) == "confirmed"])[:8]
    core = f" ({', '.join(confirmed[:3])})" if confirmed else ""
    return {
        "title": f"{title}: clickable prototype",
        "idea": f"A clickable, no-backend prototype that walks the client through the core journey{core} using sample data, "
                "so scope and look-and-feel can be approved before the build starts.",
        "screens": screens,
        "interactions": ["Navigate between every screen from the main menu", "Fill and submit the primary form with sample data",
                         "Show one empty, one loading and one error state", "Add a feedback button so the client can comment on each screen"],
    }


def build_prompt(brief: dict[str, Any], title: str, months: list[dict[str, Any]]) -> str:
    stack = _stack(_corpus(brief, title))
    items = [i for i in (brief.get("items") or []) if isinstance(i, dict)]
    confirmed = [i for i in items if _status(i) == "confirmed"]
    pending = [i for i in items if _status(i) != "confirmed"]
    deliverables = [d for d in (brief.get("deliverables") or []) if isinstance(d, dict)]
    lines = [
        "Act as a senior full-stack engineer and build the project described below.", "",
        f"Project: {title}", f"Stack: {stack['frontend']} + {stack['backend']} + {stack['data']}", "",
        "Confirmed requirements:",
        *([f"- {_title(i)}{': ' + _detail(i) if _detail(i) else ''}" for i in confirmed] or ["- (none confirmed yet)"]), "",
        "Deliverables:", *([f"- {d.get('title')}" for d in deliverables] or ["- See the requirements above"]), "",
        "Phases:", *[f"- Month {m['month']} ({m['title']}): " + "; ".join(t["title"] for t in m["tasks"]) for m in months], "",
        "Out of scope until the client confirms:", *([f"- {_title(i)}" for i in pending] or ["- Nothing pending"]), "",
        "Output: working, tested code with a short README, clean commits per deliverable, and no features beyond the confirmed scope.",
    ]
    return "\n".join(lines)


def build_assets(brief: dict[str, Any], title: str, months: list[dict[str, Any]], prompt: str | None = None) -> dict[str, Any]:
    return {
        "diagrams": build_diagrams(brief, title, months),
        "prompt": {"text": prompt or build_prompt(brief, title, months), "improved": False, "changes": []},
        "prototype": build_prototype(brief, title),
    }


# --------------------------------------------------------------------------- prompt improvement
_TYPOS = {
    "teh": "the", "recieve": "receive", "adress": "address", "wich": "which", "wiht": "with", "thier": "their",
    "definately": "definitely", "seperate": "separate", "occured": "occurred", "paymnet": "payment", "pyament": "payment",
    "authentification": "authentication", "autentication": "authentication", "databse": "database", "datbase": "database",
    "dashbord": "dashboard", "responsve": "responsive", "reponsive": "responsive", "ligin": "login", "loign": "login",
    "pasword": "password", "passwrod": "password", "functionlity": "functionality", "fucntion": "function",
    "funtion": "function", "requirment": "requirement", "requirments": "requirements", "apllication": "application",
    "aplication": "application", "websit": "website", "wesite": "website", "mobil": "mobile", "secuirty": "security",
    "securty": "security", "perfomance": "performance", "performace": "performance", "integeration": "integration",
    "intergration": "integration", "deploymnet": "deployment", "develope": "develop", "develpoment": "development",
    "desing": "design", "desgin": "design", "bakend": "backend", "fronend": "frontend", "frontned": "frontend",
    "cuztomer": "customer", "custmer": "customer",
}


def improve_prompt(raw: str, fallback_base: str) -> dict[str, Any]:
    """Deterministic clean-up: typos, spacing, capitalisation, and missing structure."""
    changes: list[str] = []
    text = re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+\n", "\n", raw.replace("\r\n", "\n"))).strip()

    fixed = 0

    def _fix(m: re.Match[str]) -> str:
        nonlocal fixed
        w = m.group(0)
        hit = _TYPOS.get(w.lower())
        if not hit:
            return w
        fixed += 1
        return hit[0].upper() + hit[1:] if w[0].isupper() else hit

    text = re.sub(r"\b[A-Za-z]+\b", _fix, text)
    if fixed:
        changes.append(f"Fixed {fixed} spelling mistake{'' if fixed == 1 else 's'}")
    squeezed = re.sub(r" {2,}", " ", text)
    if squeezed != text:
        text = squeezed
        changes.append("Removed extra spaces")
    capitalised = re.sub(r"(^|[.!?]\s+)([a-z])", lambda m: m.group(1) + m.group(2).upper(), text)
    if capitalised != text:
        text = capitalised
        changes.append("Capitalised sentences")

    words = len(text.split())
    structured = re.search(r"requirements|deliverables|constraints|output", text, re.I) is not None
    if words < 40 or not structured:
        text = f"{text}\n\n--- Added context from the approved plan ---\n{fallback_base}"
        changes.append("Prompt was short, so the approved plan context was added" if words < 40
                       else "Added the missing structure: requirements, deliverables and output format")
    elif not re.match(r"(act as|you are)", text, re.I):
        text = f"Act as a senior full-stack engineer.\n\n{text}"
        changes.append("Added a role line so the assistant knows what to do")
    if not re.search(r"[.!?:]$", text.strip()):
        text = text.strip() + "."
    if not changes:
        changes.append("Prompt was already clear. No changes needed")
    return {"text": text, "changes": changes}


def polish_text(raw: str, *, sentence: bool = False) -> str:
    """Light clean-up of anything the freelancer types: spelling, spacing, capitals. Never adds content."""
    text = re.sub(r"\n{3,}", "\n\n", re.sub(r" *\n *", "\n", re.sub(r"[ \t]+", " ", raw.replace("\r\n", "\n")))).strip()
    if not text:
        return text

    def _fix(m: re.Match[str]) -> str:
        w = m.group(0)
        hit = _TYPOS.get(w.lower())
        if not hit:
            return w
        return hit[0].upper() + hit[1:] if w[0].isupper() else hit

    text = re.sub(r"\b[A-Za-z]+\b", _fix, text)
    text = re.sub(r"\bi\b", "I", text)
    text = re.sub(r"\s+([,.!?;:])", r"\1", text)
    text = re.sub(r"(^|[.!?]\s+)([a-z])", lambda m: m.group(1) + m.group(2).upper(), text)
    if sentence and not re.search(r"[.!?:]$", text):
        text += "."
    return text


def polish_months(months: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for m in months:
        m["title"] = polish_text(str(m.get("title", "")))
        m["focus"] = polish_text(str(m.get("focus", "")))
        for t in m.get("tasks", []):
            t["title"] = polish_text(str(t.get("title", "")))
        for ms in m.get("milestones", []):
            ms["title"] = polish_text(str(ms.get("title", "")))
    return months
