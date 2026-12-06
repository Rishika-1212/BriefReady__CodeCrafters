-- =============================================================================
-- 002_tickets_and_proposals.sql
-- Brief persistence, AI cache, tickets (with state machine), proposals, invites.
-- =============================================================================

create table if not exists public.briefs (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles (id) on delete cascade,
  title           text not null default 'Untitled project',
  original_text   text not null,
  replies         jsonb not null default '[]'::jsonb,
  document        jsonb not null default '{}'::jsonb check (jsonb_typeof(document) = 'object'),
  readiness_score int not null default 0 check (readiness_score between 0 and 100),
  status          text not null default 'analysed'
                  check (status in ('analysed', 'clarifying', 'verified', 'published', 'completed')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists briefs_owner_idx on public.briefs (owner_id, created_at desc);

drop trigger if exists briefs_updated on public.briefs;
create trigger briefs_updated
  before update on public.briefs
  for each row execute function public.set_updated_at();

create table if not exists public.brief_cache (
  input_hash text primary key,
  kind       text not null,
  result     jsonb not null,
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- tickets
-- -----------------------------------------------------------------------------
create table if not exists public.tickets (
  id                     uuid primary key default gen_random_uuid(),
  owner_id               uuid not null references public.profiles (id) on delete restrict,
  brief_id               uuid references public.briefs (id) on delete set null,
  title                  text not null check (char_length(btrim(title)) between 3 and 200),
  raw_request            text not null default '',
  brief                  jsonb not null default '{}'::jsonb check (jsonb_typeof(brief) = 'object'),
  readiness_score        int not null default 0 check (readiness_score between 0 and 100),
  skills                 text[] not null check (cardinality(skills) >= 1),
  budget_min             numeric(12, 2) not null check (budget_min >= 0),
  budget_max             numeric(12, 2) not null,
  deadline               date,
  status                 text not null default 'draft' check (status in (
                           'draft', 'open', 'assigned', 'in_progress', 'delivered', 'completed', 'cancelled', 'disputed'
                         )),
  assigned_freelancer_id uuid references public.profiles (id),
  agreed_price           numeric(12, 2),
  cancelled_by           text check (cancelled_by in ('owner', 'freelancer', 'admin')),
  embedding              vector(768),
  embedding_updated_at   timestamptz,
  published_at           timestamptz,
  assigned_at            timestamptz,
  completed_at           timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (budget_max >= budget_min)
);

create index if not exists tickets_owner_idx on public.tickets (owner_id, created_at desc);
create index if not exists tickets_status_created_idx on public.tickets (status, created_at desc);
create index if not exists tickets_skills_gin_idx on public.tickets using gin (skills);
create index if not exists tickets_embedding_hnsw_idx
  on public.tickets using hnsw (embedding vector_cosine_ops);

drop trigger if exists tickets_norm on public.tickets;
create trigger tickets_norm
  before insert or update of skills on public.tickets
  for each row execute function public.normalize_skills();

drop trigger if exists tickets_updated on public.tickets;
create trigger tickets_updated
  before update on public.tickets
  for each row execute function public.set_updated_at();

-- Ticket state machine, enforced in DB as defence-in-depth.
-- Must stay in sync with backend/app/modules/tickets/service.py::TRANSITIONS.
create or replace function public.ticket_transition_allowed(old_status text, new_status text)
returns boolean
language sql
immutable
as $$
  select (old_status, new_status) in (
    ('draft', 'open'),           ('draft', 'cancelled'),
    ('open', 'assigned'),        ('open', 'cancelled'),
    ('assigned', 'open'),        ('assigned', 'in_progress'),   ('assigned', 'cancelled'),   ('assigned', 'disputed'),
    ('in_progress', 'delivered'),('in_progress', 'cancelled'), ('in_progress', 'disputed'),
    ('delivered', 'in_progress'),('delivered', 'completed'),   ('delivered', 'disputed'),
    ('disputed', 'in_progress'), ('disputed', 'completed'),    ('disputed', 'cancelled')
  );
$$;

create or replace function public.enforce_ticket_transition()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status and not public.ticket_transition_allowed(old.status, new.status) then
    raise exception 'illegal_ticket_transition: % -> %', old.status, new.status using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists tickets_state_machine on public.tickets;
create trigger tickets_state_machine
  before update of status on public.tickets
  for each row execute function public.enforce_ticket_transition();

-- -----------------------------------------------------------------------------
-- proposals & invites
-- -----------------------------------------------------------------------------
create table if not exists public.proposals (
  id            uuid primary key default gen_random_uuid(),
  ticket_id     uuid not null references public.tickets (id) on delete cascade,
  freelancer_id uuid not null references public.freelancer_profiles (user_id) on delete cascade,
  price         numeric(12, 2) not null check (price > 0),
  timeline_days int not null check (timeline_days between 1 and 730),
  note          text not null default '' check (char_length(note) <= 5000),
  assumptions   jsonb not null default '[]'::jsonb,
  status        text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'withdrawn')),
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint proposals_ticket_freelancer_key unique (ticket_id, freelancer_id)
);

create unique index if not exists proposals_one_accepted_per_ticket_idx
  on public.proposals (ticket_id)
  where status = 'accepted';
create index if not exists proposals_freelancer_idx
  on public.proposals (freelancer_id, created_at desc);

drop trigger if exists proposals_updated on public.proposals;
create trigger proposals_updated
  before update on public.proposals
  for each row execute function public.set_updated_at();

create table if not exists public.ticket_invites (
  ticket_id     uuid not null references public.tickets (id) on delete cascade,
  freelancer_id uuid not null references public.freelancer_profiles (user_id) on delete cascade,
  invited_by    uuid not null references public.profiles (id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (ticket_id, freelancer_id)
);
