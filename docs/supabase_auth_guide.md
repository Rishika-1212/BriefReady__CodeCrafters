# BriefReady v2 — Supabase Auth, RLS & Column Security Guide

How identity, row-level security, column-level `GRANT`s, and the `accept_proposal` RPC work in the unified `supabase/migrations/001`–`007` schema.

## 1. Roles & Signup Protection

- `public.profiles.role` allows `'client'`, `'freelancer'`, or `'admin'`.
- `public.handle_new_user()` accepts only `'client'` or `'freelancer'` from user signup metadata; `'admin'` cannot be self-assigned from client signup.
- Email verification is required before publishing tickets, generating AI proposal drafts, or submitting proposals (`VerifiedUser` / `require_verified_user`).

## 2. Strict Column-Level GRANTs & RLS (`006_rls_policies.sql`)

| Table | `authenticated` SELECT | `authenticated` INSERT / UPDATE |
| --- | --- | --- |
| `profiles` | All authenticated users | `UPDATE (full_name, avatar_url)` on own row (`role` and `is_guest` locked) |
| `freelancer_profiles` | Public columns **excluding `embedding`** | Own row **excluding `embedding` and `last_active_at`** |
| `tickets` | `status = 'open'` OR owner OR assigned freelancer/proposer | Own tickets (post-publish status & assignment managed by API/RPC) |
| `servers`, `brief_versions`, `change_requests`, `channels`, `messages`, `milestones`, `disputes` | Server members (or `admin` for disputes) | Scoped by membership and state machine rules |
| `jobs`, `freelancer_stats`, `brief_cache`, `channel_scope_state` | **None** | **None** (`RLS` enabled + restrictive deny-all policy) |

## 3. Atomic Proposal Acceptance (`007_rpc_transactions.sql`)

`accept_proposal(p_proposal_id, p_owner_id)` locks the ticket row, transitions `open -> assigned`, rejects competing proposals, creates the `servers` row, inserts **Brief v1** into `public.brief_versions`, provisions `#general`, `#requirements`, and `#deliverables`, adds client & freelancer memberships, pins the brief, and generates initial `pending` deliverable milestones (`max_revisions = 2`).
