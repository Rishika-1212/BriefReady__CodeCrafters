-- =============================================================================
-- 011_freelancer_workflow.sql
-- Additive only. Adds the #progress channel kind and the project plan table.
-- Existing rows, functions and policies are untouched.
-- =============================================================================

-- 1. Allow a 'progress' channel (plan + milestone tracking). Created lazily by the API on existing servers.
alter table public.channels drop constraint if exists channels_kind_check;
alter table public.channels
  add constraint channels_kind_check
  check (kind in ('general', 'progress', 'requirements', 'deliverables', 'custom'));

-- 2. One plan per project server. Re-generating bumps `version` in place.
create table if not exists public.project_plans (
  id              uuid primary key default gen_random_uuid(),
  server_id       uuid not null unique references public.servers (id) on delete cascade,
  version         int not null default 1 check (version >= 1),
  status          text not null default 'draft'
                  check (status in ('draft', 'pending_client', 'accepted', 'changes_requested')),
  summary         jsonb not null default '{}'::jsonb check (jsonb_typeof(summary) = 'object'),
  months          jsonb not null default '[]'::jsonb check (jsonb_typeof(months) = 'array'),
  cost            jsonb not null default '{}'::jsonb check (jsonb_typeof(cost) = 'object'),
  final_cost      numeric(12, 2) not null default 0 check (final_cost >= 0),
  baseline        jsonb not null default '{}'::jsonb check (jsonb_typeof(baseline) = 'object'),
  plan_note       text not null default '' check (char_length(plan_note) <= 3000),
  cost_note       text not null default '' check (char_length(cost_note) <= 3000),
  client_feedback text check (client_feedback is null or char_length(client_feedback) <= 3000),
  assets          jsonb check (assets is null or jsonb_typeof(assets) = 'object'),
  created_by      uuid references public.profiles (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  submitted_at    timestamptz,
  decided_at      timestamptz
);

drop trigger if exists project_plans_updated on public.project_plans;
create trigger project_plans_updated
  before update on public.project_plans
  for each row execute function public.set_updated_at();

-- Same posture as every other table: RLS on, no client grants. Only the API (service connection) reads and writes it.
alter table public.project_plans enable row level security;
revoke all on public.project_plans from anon, authenticated;
