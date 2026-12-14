-- BriefReady v2: general dispute reports ("Report Dispute" in the client/freelancer sidebar).
--
-- Project disputes (public.disputes) stay exactly as they are: they require a ticket, flip the ticket/server to
-- 'disputed' and are resolved with resume/complete/cancel. A general report is only a message to the admin team: it
-- may have no project, never changes any project/milestone/user state, and has its own review workflow.
--
-- Access: the FastAPI backend (database role) is the only reader/writer. RLS is enabled with no policies and no
-- grants to anon/authenticated, so `admin_notes` (internal) can never be read through the REST API.
create table if not exists public.general_disputes (
  id                 uuid primary key default gen_random_uuid(),
  reporter_id        uuid not null references public.profiles (id) on delete cascade,
  reporter_role      text not null check (reporter_role in ('client', 'freelancer')),
  -- 'user': a specific client/freelancer; 'admin': the platform admin team (no user id is invented for it).
  reported_target    text not null default 'user' check (reported_target in ('user', 'admin')),
  reported_user_id   uuid references public.profiles (id) on delete set null,
  reported_user_role text check (reported_user_role in ('client', 'freelancer')),
  ticket_id          uuid references public.tickets (id) on delete set null,
  reason             text not null check (char_length(btrim(reason)) between 20 and 2000),
  status             text not null default 'open' check (status in ('open', 'under_review', 'resolved', 'dismissed')),
  admin_notes        text check (admin_notes is null or char_length(admin_notes) <= 4000),
  resolved_by        uuid references public.profiles (id) on delete set null,
  resolved_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint general_disputes_admin_target_has_no_user
    check (reported_target <> 'admin' or (reported_user_id is null and reported_user_role is null)),
  constraint general_disputes_not_self check (reported_user_id is null or reported_user_id <> reporter_id),
  constraint general_disputes_resolution_stamp
    check ((status in ('resolved', 'dismissed')) = (resolved_at is not null))
);

create index if not exists general_disputes_status_created_idx on public.general_disputes (status, created_at desc);
create index if not exists general_disputes_reporter_idx on public.general_disputes (reporter_id, created_at desc);
create index if not exists general_disputes_reported_idx on public.general_disputes (reported_user_id) where reported_user_id is not null;
create index if not exists general_disputes_ticket_idx on public.general_disputes (ticket_id) where ticket_id is not null;

create or replace function public.general_disputes_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists general_disputes_updated on public.general_disputes;
create trigger general_disputes_updated
  before update on public.general_disputes
  for each row execute function public.general_disputes_touch();

alter table public.general_disputes enable row level security;
revoke all on public.general_disputes from anon, authenticated;
