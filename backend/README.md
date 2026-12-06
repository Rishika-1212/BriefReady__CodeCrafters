# BriefReady Backend API (v2)

REST API + background worker powering BriefReady v2:  
Briefs -> verified tickets -> AI Proposal Copilot -> project servers -> dual-approved brief versions -> deliverable milestones (`pending -> in_progress -> submitted -> accepted | revision_requested`, max 2 revisions, 7-day auto-accept) -> anti-gaming reviews & admin disputes.

**Stack:** Python 3.12, FastAPI, Pydantic v2, `asyncpg`, `briefready-ai` (`gemini-3.5-flash-lite` + `gemini-embedding-2` 768-d), `pgvector`, `httpx`.

## Configuration (`backend/.env.example`)

- `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_SECRET`, `DATABASE_URL`
- `AI_ENGINE_MODE=auto` (`package` -> `http` -> `gemini`)
- `GEMINI_MODEL=gemini-3.5-flash-lite`, `GEMINI_EMBEDDING_MODEL=gemini-embedding-2`, `EMBEDDING_DIM=768`
- `AUTO_ACCEPT_DAYS=7`, `AUTO_ACCEPT_SWEEP_INTERVAL_S=60`

## Key Routes (`/api/v1`)

- **Briefs:** `POST /briefs/analyze`, `POST /briefs/{id}/replies`, `GET/PATCH /briefs/{id}`
- **Tickets & Proposals:** `POST/GET /tickets`, `POST /tickets/{id}/publish` (verified email, max 5 open/client), `POST /tickets/{id}/proposals/draft` (AI Proposal Copilot), `POST /tickets/{id}/proposals` (max 10/day), `POST /proposals/{id}/accept`, `POST /proposals/{id}/withdraw` (`assigned -> open` + archives server)
- **Disputes & Admin:** `POST /tickets/{id}/dispute`, `GET /admin/disputes`, `POST /admin/disputes/{id}/resolve`
- **Search:** `POST /search/freelancers`, `GET /search/freelancers` (weights `0.50` semantic / `0.25` skills / `0.15` reputation / `0.10` recency; filters `fp.min_project_budget <= budget_max`)
- **Servers & Versioning:** `GET /servers`, `GET /servers/{id}`, `GET /servers/{id}/brief-versions`, `GET/POST /channels/{id}/messages`, `POST /messages/{id}/scope-flag`, `POST /change-requests/{id}/accept` (dual approval creates `brief_versions` row + milestone)
- **Deliverable Milestones & Reviews:** `POST/GET /servers/{id}/milestones`, `POST /milestones/{id}/start`, `POST /milestones/{id}/submit`, `POST /milestones/{id}/review` (`accept` or `request_revision` up to `max_revisions=2`), `POST/GET /servers/{id}/reviews` (`counts_for_ranking` anti-gaming checks)

## Tests

```powershell
.\.venv\Scripts\python.exe -m pytest backend/tests --ignore=backend/tests/integration -v
```
