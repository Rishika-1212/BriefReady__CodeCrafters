-- 013: Admin-issued warnings (official notices to a reported client/freelancer).
-- A warning never changes an account, project or dispute; it is a permanent, admin-written record that the
-- recipient can read (and mark read) through the API. All access goes through the backend (no table grants).
begin;

create table if not exists public.user_warnings (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,      -- recipient
  report_id   uuid references public.general_disputes (id) on delete set null,
  dispute_id  uuid references public.disputes (id) on delete set null,
  issued_by   uuid references public.profiles (id) on delete set null,
  title       text not null check (char_length(btrim(title)) between 3 and 120),
  message     text not null check (char_length(btrim(message)) between 20 and 2000),
  admin_note  text check (admin_note is null or char_length(admin_note) <= 2000),
  is_read     boolean not null default false,
  created_at  timestamptz not null default now(),
  read_at     timestamptz,
  constraint user_warnings_one_source check (num_nonnulls(report_id, dispute_id) <= 1),
  constraint user_warnings_read_stamp check (is_read = (read_at is not null))
);

create index if not exists user_warnings_user_idx on public.user_warnings (user_id, created_at desc);
create index if not exists user_warnings_unread_idx on public.user_warnings (user_id) where not is_read;
create index if not exists user_warnings_created_idx on public.user_warnings (created_at desc);
create index if not exists user_warnings_report_idx on public.user_warnings (report_id) where report_id is not null;
create index if not exists user_warnings_dispute_idx on public.user_warnings (dispute_id) where dispute_id is not null;

-- Permanent record: only the read flag may change, and only from unread to read.
create or replace function public.user_warnings_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id or new.title is distinct from old.title
     or new.message is distinct from old.message or new.admin_note is distinct from old.admin_note
     or new.created_at is distinct from old.created_at or new.issued_by is distinct from old.issued_by
     or (old.report_id is not null and new.report_id is distinct from old.report_id and new.report_id is not null)
     or (old.dispute_id is not null and new.dispute_id is distinct from old.dispute_id and new.dispute_id is not null) then
    raise exception 'Issued warnings are a permanent record and cannot be edited';
  end if;
  if old.is_read and not new.is_read then
    raise exception 'A read warning cannot be marked unread';
  end if;
  return new;
end;
$$;

drop trigger if exists user_warnings_guard on public.user_warnings;
create trigger user_warnings_guard before update on public.user_warnings
  for each row execute function public.user_warnings_guard();

alter table public.user_warnings enable row level security;
revoke all on public.user_warnings from anon, authenticated;

commit;
