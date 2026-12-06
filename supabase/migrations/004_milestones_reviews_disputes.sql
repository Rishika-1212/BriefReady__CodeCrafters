-- =============================================================================
-- 004_milestones_reviews_disputes.sql
-- Deliverable-linked milestone progress (no payment gateway/escrow), disputes,
-- anti-gaming reviews, and denormalised freelancer ranking stats.
-- =============================================================================

create table if not exists public.milestones (
  id                uuid primary key default gen_random_uuid(),
  server_id         uuid not null references public.servers (id) on delete cascade,
  brief_item_id     text,
  title             text not null check (char_length(btrim(title)) between 1 and 200),
  description       text not null default '',
  position          int not null default 0,
  status            text not null default 'pending'
                    check (status in ('pending', 'in_progress', 'submitted', 'accepted', 'revision_requested')),
  due_date          date,
  submission_note   text,
  submission_url    text,
  revision_note     text,
  revision_count    int not null default 0 check (revision_count >= 0),
  max_revisions     int not null default 2 check (max_revisions >= 0),
  is_change_request boolean not null default false,
  started_at        timestamptz,
  submitted_at      timestamptz,
  auto_accept_at    timestamptz,
  accepted_at       timestamptz,
  auto_accepted     boolean not null default false,
  created_by        uuid references public.profiles (id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists milestones_server_idx on public.milestones (server_id, position, created_at);
create index if not exists milestones_auto_accept_idx
  on public.milestones (auto_accept_at)
  where status = 'submitted' and auto_accept_at is not null;

drop trigger if exists milestones_updated on public.milestones;
create trigger milestones_updated
  before update on public.milestones
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- disputes (admin-resolved)
-- -----------------------------------------------------------------------------
create table if not exists public.disputes (
  id              uuid primary key default gen_random_uuid(),
  ticket_id       uuid not null references public.tickets (id) on delete cascade,
  server_id       uuid references public.servers (id) on delete set null,
  raised_by       uuid not null references public.profiles (id),
  reason          text not null check (char_length(btrim(reason)) between 5 and 2000),
  status          text not null default 'open' check (status in ('open', 'resolved')),
  resolution      text check (resolution in ('resume', 'complete', 'cancel')),
  resolution_note text,
  resolved_by     uuid references public.profiles (id),
  resolved_at     timestamptz,
  created_at      timestamptz not null default now()
);

create unique index if not exists disputes_one_open_per_ticket_idx
  on public.disputes (ticket_id)
  where status = 'open';

-- -----------------------------------------------------------------------------
-- reviews (anti-gaming counts_for_ranking)
-- -----------------------------------------------------------------------------
create table if not exists public.reviews (
  id                 uuid primary key default gen_random_uuid(),
  server_id          uuid not null references public.servers (id) on delete cascade,
  reviewer_id        uuid not null references public.profiles (id) on delete cascade,
  reviewee_id        uuid not null references public.profiles (id) on delete cascade,
  reviewee_role      text not null check (reviewee_role in ('owner', 'freelancer')),
  rating             smallint not null check (rating between 1 and 5),
  comment            text not null default '' check (char_length(comment) <= 2000),
  counts_for_ranking boolean not null default false,
  ineligible_reason  text,
  created_at         timestamptz not null default now(),
  constraint reviews_server_reviewer_key unique (server_id, reviewer_id),
  constraint reviews_no_self_review check (reviewer_id <> reviewee_id)
);

create index if not exists reviews_reviewee_idx on public.reviews (reviewee_id, reviewee_role, created_at desc);

-- -----------------------------------------------------------------------------
-- freelancer_stats
-- -----------------------------------------------------------------------------
create table if not exists public.freelancer_stats (
  user_id         uuid primary key references public.freelancer_profiles (user_id) on delete cascade,
  rating_sum      numeric(10, 2) not null default 0,
  review_count    int not null default 0 check (review_count >= 0),
  accepted_count  int not null default 0 check (accepted_count >= 0),
  completed_count int not null default 0 check (completed_count >= 0),
  updated_at      timestamptz not null default now()
);
