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
├── supabase/                   # Unified PostgreSQL + pgvector migrations (001–013) & seed.sql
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

Apply the numbered migrations `001` through `009` in order, then generate/load the synthetic dataset (**200** freelancers, **600** past projects/briefs, **40** clients, **815** tickets, and **768**-d embeddings):

```powershell
# Regenerate supabase/seed.sql cleanly (optional — already checked in)
.\.venv\Scripts\python.exe scripts/generate_mock_data.py

# Apply schema + RLS + RPCs + seed to your Supabase/Postgres database
foreach ($f in Get-ChildItem supabase\migrations\*.sql | Where-Object { $_.Name -lt '010' } | Sort-Object Name) {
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

### 4c. Rate Limiting, Duplicate Protection & Uploads

One limiter (`backend/app/core/rate_limit.py`) guards every `/api/v1` route. Logged-in callers are keyed by their
verified Supabase user id, anonymous callers by IP. Each request is checked against the global limit and the endpoint's
policy in one atomic Redis script. Over the limit, the API answers **HTTP 429** with a readable `detail` and a
`Retry-After` header. Counters expire on their own.

| Area | Default (per user) | Env var |
|---|---|---|
| Any API call | 120 / min (30 / min per IP when unauthenticated) | `RATE_LIMIT_GLOBAL_USER`, `RATE_LIMIT_GLOBAL_IP` |
| AI brief analysis + replies | 5 / 10 min, 20 / hour | `RATE_LIMIT_AI_BRIEF` |
| AI proposal drafts | 10 / 10 min, 40 / hour | `RATE_LIMIT_AI_PROPOSAL` |
| File uploads | 5 / min, 30 / hour | `RATE_LIMIT_UPLOAD` |
| Chat messages | 10 / 10 s, 60 / min | `RATE_LIMIT_CHAT` |
| Freelancer search | 10 / min, 100 / hour | `RATE_LIMIT_SEARCH` |
| Ticket matches | 20 / min, 200 / hour | `RATE_LIMIT_MATCHES` |
| Ticket creation · proposals | 5 / min, 30 / hour each | `RATE_LIMIT_TICKET_CREATE`, `RATE_LIMIT_PROPOSAL_SUBMIT` |
| Milestone actions · reviews · disputes | 20 / min · 5 / min · 3 / 10 min | `RATE_LIMIT_MILESTONE`, `RATE_LIMIT_REVIEW`, `RATE_LIMIT_DISPUTE` |

* **Multiple instances:** set `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` in `backend/.env` (server only).
  Without them each process keeps its own in-memory counters, and staging/production log a warning.
  Behind a proxy, run uvicorn with `--proxy-headers --forwarded-allow-ips=<proxy ip>` so per-IP limits see the real client.
* **Duplicate submissions:** creating tickets, proposals, milestones, reviews and disputes is idempotent.
  An `Idempotency-Key` header replays the first response for 24 h. Without the header, an identical request within
  10 s (a double-click) replays the original response instead of creating a second record.
* **Uploads:** the browser asks `POST /api/v1/servers/{id}/uploads` for a single-use signed upload URL. The API checks
  project membership, the 25 MB limit, the MIME allow-list, the upload rate limit and the per-project quota (1 GB).
  The file then goes straight to Supabase Storage. When the file message is posted, the API re-checks the stored
  object's real size and type. A message that fails to post deletes its upload, and the worker sweeps uploads that
  were never attached after 24 h.
* **Migration `010_storage_hardening.sql` (Storage only):**
  * sets the `deliverables` bucket's own 25 MB limit and MIME allow-list (PDF, DOCX, TXT, PNG, JPG/JPEG, WEBP, ZIP);
  * drops the old direct browser upload policy `deliverables_insert_server_members` (read and delete policies are kept);
  * adds a unique index so one stored file can be attached to only one chat message.
  * **Apply it only after the updated backend and frontend are deployed and uploads work through the API.** An older
    frontend that uploads directly to Storage stops working once it is applied.
* **Migration `011_restrict_direct_writes.sql` (kept separate, not applied automatically):** revokes direct PostgREST
  `INSERT` for `anon`/`authenticated` on messages, tickets, proposals, milestones and reviews, so the API's limits cannot be
  bypassed. SELECT, UPDATE, DELETE, RLS policies and Realtime are unchanged. Apply it manually, after 010, once posting
  a chat message, creating a ticket, submitting a proposal, creating a milestone and creating a review have all been
  tested through the app. Migration `012_general_disputes.sql` (Report Dispute) is independent of 010/011 and applies after them.
* **Login / password recovery** go straight to Supabase Auth, which enforces its own per-IP limits. Review them in
  Dashboard → Authentication → Rate Limits, and consider enabling CAPTCHA (Authentication → Attack Protection). The
  login form also backs off after three failed attempts and explains Supabase's 429s.

### 4d. Report Dispute

Clients and freelancers have a **Report Dispute** page in the sidebar (below Project/Active Servers). They pick a person
of the opposite role (search by name or email; emails are shown masked) or the **Admin** team, optionally one of their
own projects involving that person, and describe the issue (20–2000 characters).

* **Submit:** `POST /api/v1/reports` (`{target_type: "user"|"admin", reported_user_id, ticket_id, reason}`). The server
  checks the person exists and has the opposite role, blocks self-reports, and only accepts a project that belongs to the
  reporter and involves the reported person. Helpers: `GET /api/v1/reports/people?q=`, `GET /api/v1/reports/projects?with_user=`,
  `GET /api/v1/reports/mine`. Submissions share the `dispute` rate limit and are duplicate-protected.
* **Storage:** migration `012_general_disputes.sql` adds `public.general_disputes` (project optional; reports to the admin
  team store no user id). Existing project disputes (`public.disputes`) are unchanged, and a general report never changes
  a ticket, milestone or account.
* **Admin:** the existing **Dispute Queue** (`GET /api/v1/admin/disputes`) now returns both kinds in one list
  (`kind: "project" | "general"`, plus reporter/reported names and roles). Project disputes keep **Resolve**; general
  reports get **Review**: `PATCH /api/v1/admin/reports/{id}` sets `under_review`, `resolved` or `dismissed` and stores
  internal notes (never shown to the reporter).
* Apply `012` after `011`. Demo mode has no real accounts, so the page explains it needs the live backend.

### 4e. Issue Warning (admin)

* From the Dispute Queue an admin can **Issue Warning** to the *reported* user of a report or project dispute (never the
  reporter; not offered for reports to the admin team). The modal offers editable neutral templates, an internal note that
  the user never sees, and a confirmation step. The recipient is re-derived and checked on the server; the sender is the
  authenticated admin. A warning never suspends an account or changes a project or dispute status.
* **Storage:** migration `013_user_warnings.sql` adds `public.user_warnings` (RLS on, no client grants; a trigger makes issued
  warnings permanent: only unread -> read can change). Apply `013` after `012`.
* **API:** `POST/GET /api/v1/admin/warnings`, `GET /api/v1/admin/warnings/{id}` (admin); `GET /api/v1/warnings/mine`,
  `PATCH /api/v1/warnings/{id}/read` (recipient only). Double clicks / retries are de-duplicated (idempotency key).
* **Delivery:** clients and freelancers get a **Warnings** sidebar item with an unread badge (refreshed on navigation, focus
  and every minute) and an inbox page. Admins see **Warning History** and a *Warnings issued* section on each profile.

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
