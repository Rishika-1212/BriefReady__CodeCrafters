# BriefReady v2 — Clarity Before Commitment

BriefReady transforms unstructured client requests into verifiable project briefs, verified marketplace tickets, scope-protected AI proposal drafts, dual-approved versioned contracts, deliverable-linked milestones, and anti-gaming freelancer rankings.

---

## System Architecture

```text
briefReady_CodeCrafters/
├── ai_engine/                  # Editable Python package (`briefready-ai`)
│   └── briefready_ai/          # spaCy en_core_web_sm (parser/textcat disabled), RapidFuzz,
│                               # Gemini 3.5 Flash Lite extraction/copilot, gemini-embedding-2 (768-d)
├── backend/                    # FastAPI + asyncpg REST API & async background worker
│   ├── app/core/               # Auth (VerifiedUser / AdminUser), Config, DB pool, AIEngineClient
│   ├── app/modules/            # brief, tickets (+ Copilot, withdraw, disputes), search, servers, milestones, reviews
│   └── app/worker/             # Job runner: scope guard, embedding queue, 7-day auto-accept sweep
├── frontend/                   # React + TypeScript + Vite SPA (botanical #F7F5EE & #234634 theme)
│   └── src/features/           # brief, tickets, search, servers, chat, milestones, reviews, admin
├── supabase/                   # Unified PostgreSQL + pgvector migrations (001–007) & seed.sql
├── scripts/                    # Synthetic dataset generator (`generate_mock_data.py`)
└── start_dev.ps1               # Windows local stack launcher (API + worker + Vite)
```

### Core Capabilities

1. **AI Brief Analyzer & Verifiable Receipt View:** Extracts requirements with character-level spans, quotes, vagueness flags, and a Clarification Readiness Score, linking items directly to the locked client receipt via smooth click-to-highlight scroll.
2. **Verified Tickets, Anti-Spam & AI Proposal Copilot:** Enforces verified email gates, max 5 open tickets per client, and max 10 proposals/day per freelancer. Freelancers see the **TBC factor** and can generate a Copilot draft quoting **Confirmed** items only while listing **TBC** items as explicit assumptions. Freelancers can withdraw cleanly (`assigned -> open`, archiving the server).
3. **Project Servers & Dual-Approval Brief Versioning:** Private channels (`#general`, `#requirements`, `#deliverables`), live Scope Guard drift alerts synced over Supabase Realtime (`messages`, `milestones`, `brief_versions`), and dual-approval scope change requests (`POST /api/v1/change-requests/{id}/accept`) that snapshot a new `brief_versions` row once both parties accept.
4. **Deliverable Milestones (No Payment Gateway):** Tracks `pending -> in_progress -> submitted -> accepted | revision_requested` with capped revisions (`max_revisions = 2`), 7-day automatic acceptance via the background worker, and admin dispute escalation/resolution (`/admin/disputes`).
5. **Explainable Search & Anti-Gaming Reviews:** Combines `0.50` semantic similarity (`gemini-embedding-2`, 768-d) + `0.25` skill match + `0.15` Bayesian reputation + `0.10` recency, enforces `fp.min_project_budget <= budget_max`, reserves new-talent slots (4th & 8th), and filters reviews via `counts_for_ranking` (verified emails, account >= 7d, project >= 3d, first pair review) plus fair completion math excluding client-cancelled tickets.

---

## Step-by-Step Setup Instructions

### 1. Python Environment & Editable AI Engine

```powershell
python -m venv .venv --system-site-packages
.\.venv\Scripts\python.exe -m pip install -e ./ai_engine
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.\.venv\Scripts\python.exe -m spacy download en_core_web_sm
```

### 2. Frontend Dependencies

```powershell
Push-Location frontend
npm install
Pop-Location
```

### 3. Environment Configuration

Copy `.env.example` files and fill in your credentials:
- `ai_engine/.env` (`GEMINI_API_KEY`, `BRIEFREADY_EXTRACTION_MODEL=gemini-3.5-flash-lite`, `BRIEFREADY_EMBEDDING_MODEL=gemini-embedding-2`, `BRIEFREADY_EMBEDDING_DIMENSIONS=768`)
- `backend/.env` (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_SECRET`, `DATABASE_URL`, `GEMINI_API_KEY`)
- `frontend/.env` (`VITE_API_URL=http://localhost:8000`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`; omit to run interactive local demo mode with sample data)

### 4. Supabase Migrations & Synthetic Seed Data

Apply all numbered migrations (`001` through `009`) in order, then generate/load the synthetic dataset (**200** freelancers, **600** past projects/briefs, **40** clients, **815** tickets, and **768**-d embeddings):

```powershell
# Regenerate supabase/seed.sql cleanly (optional — already checked in)
.\.venv\Scripts\python.exe scripts/generate_mock_data.py

# Apply schema + RLS + RPCs + seed to your Supabase/Postgres database
foreach ($f in Get-ChildItem supabase\migrations\*.sql | Sort-Object Name) {
  psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f $f.FullName
}
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f supabase\seed.sql
```

### 4b. Admin Login (local / demo only)

Admins sign in from the **Admin** card on the login page (email + password only; no sign-up, Google or guest).
Admin rights come exclusively from `public.profiles.role = 'admin'`, which the backend `require_admin`
dependency checks on every `/api/v1/admin/*` call. Sign-up metadata can never grant admin.

Create or promote the admin account (uses `SUPABASE_SECRET_KEY` + `DATABASE_URL` from `backend/.env`, server-side only):

```powershell
.\backend\venv\Scripts\python.exe backend\scripts\create_admin.py            # idempotent
.\backend\venv\Scripts\python.exe backend\scripts\create_admin.py --reset-password
```

With `APP_ENV=development` (the default) and no overrides this creates **`admin@gmail.com` / `admin123`**.
Set `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `backend/.env` to change them; any other `APP_ENV` *requires* them.
The demo password is weak: never use it on a shared or production project.

Manual alternative: Supabase Dashboard → Authentication → Add user (auto-confirm), then
`update public.profiles set role = 'admin' where id = '<user uuid>';`

### 5. Run the Full Development Stack

```powershell
# Launches FastAPI (:8000), async background worker, and Vite (:5173)
.\start_dev.ps1
```

Health check: `GET http://127.0.0.1:8000/health` reports database connectivity, Gemini readiness, and active AI engine mode.

---

## Verification & Testing

```powershell
# AI engine unit suite (preprocessor, firewall, readiness, scope detector, proposal copilot)
.\.venv\Scripts\python.exe -m pytest ai_engine/tests -v

# Backend API, migrations, auth, ranking & v2 business-rule suite
.\.venv\Scripts\python.exe -m pytest backend/tests --ignore=backend/tests/integration -v

# Frontend TypeScript check, Vite production bundle & Vitest smoke suite
Push-Location frontend
npm run build
npm test
Pop-Location
```
