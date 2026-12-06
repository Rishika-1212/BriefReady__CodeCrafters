-- =============================================================================
-- 003_servers_channels_messages.sql
-- Project servers, dual-approval brief_versions / change_requests, channels,
-- memberships, messages, and scope_check cursor state.
-- =============================================================================

create table if not exists public.servers (
  id            uuid primary key default gen_random_uuid(),
  ticket_id     uuid not null references public.tickets (id) on delete restrict,
  name          text not null check (char_length(btrim(name)) > 0),
  owner_id      uuid not null references public.profiles (id) on delete restrict,
  freelancer_id uuid not null references public.profiles (id) on delete restrict,
  brief         jsonb not null default '{}'::jsonb check (jsonb_typeof(brief) = 'object'),
  brief_version int not null default 1 check (brief_version >= 1),
  agreed_price  numeric(12, 2) not null default 0,
  status        text not null default 'active' check (status in ('active', 'completed', 'archived', 'disputed')),
  archived_at   timestamptz,
  created_at    timestamptz not null default now()
);

-- At most one active/completed/disputed server per ticket; archived servers remain for audit
-- if a freelancer withdraws (assigned -> open) and a new freelancer is later assigned.
create unique index if not exists servers_one_active_per_ticket_idx
  on public.servers (ticket_id)
  where status <> 'archived';

create index if not exists servers_owner_idx on public.servers (owner_id);
create index if not exists servers_freelancer_idx on public.servers (freelancer_id);

-- -----------------------------------------------------------------------------
-- Dual-approval brief versioning & scope change requests
-- -----------------------------------------------------------------------------
create table if not exists public.change_requests (
  id                     uuid primary key default gen_random_uuid(),
  server_id              uuid not null references public.servers (id) on delete cascade,
  scope_flag_message_id  uuid,
  proposed_item          text not null check (char_length(btrim(proposed_item)) between 1 and 2000),
  quote                  text,
  reason                 text,
  price_delta            numeric(12, 2) not null default 0 check (price_delta >= 0),
  milestone_title        text,
  status                 text not null default 'pending' check (status in ('pending', 'accepted', 'dismissed')),
  client_accepted_at     timestamptz,
  freelancer_accepted_at timestamptz,
  created_by             uuid references public.profiles (id),
  resolved_at            timestamptz,
  created_at             timestamptz not null default now()
);

create index if not exists change_requests_server_idx on public.change_requests (server_id, created_at desc);

create table if not exists public.brief_versions (
  id                uuid primary key default gen_random_uuid(),
  server_id         uuid not null references public.servers (id) on delete cascade,
  version           int not null check (version >= 1),
  brief             jsonb not null check (jsonb_typeof(brief) = 'object'),
  change_request_id uuid references public.change_requests (id) on delete set null,
  created_by        uuid references public.profiles (id),
  created_at        timestamptz not null default now(),
  unique (server_id, version)
);

create index if not exists brief_versions_server_idx on public.brief_versions (server_id, version desc);

-- -----------------------------------------------------------------------------
-- channels / memberships / messages / scope state
-- -----------------------------------------------------------------------------
create table if not exists public.channels (
  id         uuid primary key default gen_random_uuid(),
  server_id  uuid not null references public.servers (id) on delete cascade,
  name       text not null check (name ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  kind       text not null default 'custom' check (kind in ('general', 'requirements', 'deliverables', 'custom')),
  position   int not null default 0,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  constraint channels_server_name_key unique (server_id, name)
);

create table if not exists public.memberships (
  server_id uuid not null references public.servers (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  role      text not null default 'member' check (role in ('owner', 'freelancer', 'member')),
  joined_at timestamptz not null default now(),
  primary key (server_id, user_id)
);

create index if not exists memberships_user_idx on public.memberships (user_id);

create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  seq        bigint generated always as identity,
  channel_id uuid not null references public.channels (id) on delete cascade,
  server_id  uuid not null references public.servers (id) on delete cascade,
  author_id  uuid references public.profiles (id) on delete set null,
  kind       text not null default 'user' check (kind in ('user', 'system', 'brief', 'scope_flag', 'file')),
  content    text not null default '' check (char_length(content) <= 20000),
  metadata   jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  pinned     boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists messages_channel_seq_idx on public.messages (channel_id, seq);
create index if not exists messages_channel_created_idx on public.messages (channel_id, created_at desc);
create index if not exists messages_pending_flags_idx on public.messages (server_id)
  where kind = 'scope_flag' and (metadata ->> 'status') = 'pending';

create table if not exists public.channel_scope_state (
  channel_id      uuid primary key references public.channels (id) on delete cascade,
  last_seq        bigint not null default 0,
  last_checked_at timestamptz
);
