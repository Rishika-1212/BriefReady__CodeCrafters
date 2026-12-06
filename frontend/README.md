# BriefReady Frontend

React + TypeScript + Vite SPA for BriefReady v2.

## Environment Variables (`frontend/.env.example`)

| Variable | Description |
| --- | --- |
| `VITE_API_URL` | FastAPI backend base URL (`http://localhost:8000`). Omit to run in local demo mode. |
| `VITE_SUPABASE_URL` | Supabase project URL for auth and realtime subscriptions. |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon key. |

## Features & Routes

- **Brief Analyzer & What-If Playground** (`/`, `/brief/:id`, `/projects`, `/templates`) — analyzes client requests, resolves TBC items via client replies, lets clients edit deliverables.
- **Verified Tickets & AI Proposal Copilot** (`/tickets`) — browse verified tickets, inspect TBC factor, generate AI Copilot proposal drafts quoting Confirmed scope only and listing TBC assumptions, or withdraw from early assigned projects.
- **Explainable Search** (`/search`) — filters by `min_project_budget`, displays `0.50` semantic / `0.25` skills / `0.15` reputation / `0.10` recency breakdown and new-talent discovery slots (4th and 8th).
- **Project Servers & Milestones** (`/servers`) — live chat, Scope Guard dual-approval change requests creating versioned `brief_versions` snapshots, deliverable progress milestones (`pending -> in_progress -> submitted -> accepted | revision_requested`, max 2 revisions, 7-day auto-accept), and anti-gaming reviews.
- **Admin Disputes** (`/admin/disputes`) — resolve escalated project disputes.

## Commands

```powershell
npm run build
npm test
```
