-- =============================================================================
-- 014_mutual_proposal_acceptance.sql
-- Mutual proposal acceptance:
--   pending -> accepted_pending_confirmation (client accepts, no server created)
--   accepted_pending_confirmation -> accepted (freelancer confirms, atomic server creation)
--   accepted_pending_confirmation -> rejected (freelancer declines)
-- =============================================================================

-- 1. Expand proposals.status check constraint safely
do $$
declare
  c_name text;
begin
  select conname into c_name
  from pg_constraint
  where conrelid = 'public.proposals'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) like '%status%';
  if c_name is not null then
    execute format('alter table public.proposals drop constraint %I', c_name);
  end if;
end $$;

alter table public.proposals
  add constraint proposals_status_check
  check (status in ('pending', 'accepted_pending_confirmation', 'accepted', 'rejected', 'withdrawn', 'expired'));

-- 2. Enforce at most one active accepted or awaiting-confirmation proposal per ticket
drop index if exists public.proposals_one_accepted_per_ticket_idx;
create unique index if not exists proposals_one_accepted_per_ticket_idx
  on public.proposals (ticket_id)
  where status in ('accepted_pending_confirmation', 'accepted');

-- 3. Client acceptance RPC: pending -> accepted_pending_confirmation (no server created)
create or replace function public.accept_proposal(
  p_proposal_id uuid,
  p_actor       uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller    uuid := auth.uid();
  v_ticket_id uuid;
  v_ticket    public.tickets%rowtype;
  v_prop      public.proposals%rowtype;
begin
  if p_proposal_id is null or p_actor is null then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  if v_caller is not null and v_caller <> p_actor then
    raise exception 'not_ticket_owner' using errcode = 'P0001';
  end if;

  select ticket_id into v_ticket_id from public.proposals where id = p_proposal_id;
  if not found then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  select * into v_ticket from public.tickets where id = v_ticket_id for update;
  if v_ticket.owner_id <> p_actor then
    raise exception 'not_ticket_owner' using errcode = 'P0001';
  end if;

  select * into v_prop from public.proposals where id = p_proposal_id for update;

  -- Idempotent if already awaiting freelancer confirmation
  if v_prop.status = 'accepted_pending_confirmation' then
    return jsonb_build_object(
      'server_id', null,
      'ticket_id', v_ticket.id,
      'proposal_id', v_prop.id,
      'status', 'accepted_pending_confirmation',
      'channels', '[]'::jsonb
    );
  end if;

  if v_ticket.status <> 'open' then
    raise exception 'ticket_not_open' using errcode = 'P0001';
  end if;

  if v_prop.status <> 'pending' then
    raise exception 'proposal_not_pending' using errcode = 'P0001';
  end if;

  update public.proposals
     set status = 'accepted_pending_confirmation',
         updated_at = now()
   where id = v_prop.id;

  return jsonb_build_object(
    'server_id', null,
    'ticket_id', v_ticket.id,
    'proposal_id', v_prop.id,
    'status', 'accepted_pending_confirmation',
    'channels', '[]'::jsonb
  );
end;
$$;

revoke all on function public.accept_proposal(uuid, uuid) from public, anon, authenticated;

-- 4. Freelancer confirmation RPC: accepted_pending_confirmation -> accepted + atomic server creation
create or replace function public.confirm_proposal(
  p_proposal_id uuid,
  p_actor       uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller    uuid := auth.uid();
  v_ticket_id uuid;
  v_ticket    public.tickets%rowtype;
  v_prop      public.proposals%rowtype;
  v_server_id uuid;
  v_general   uuid;
  v_req       uuid;
  v_deliv     uuid;
  v_deliv_rec jsonb;
  v_pos       int := 0;
  v_channels  jsonb;
begin
  if p_proposal_id is null or p_actor is null then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  if v_caller is not null and v_caller <> p_actor then
    raise exception 'not_proposal_freelancer' using errcode = 'P0001';
  end if;

  select ticket_id into v_ticket_id from public.proposals where id = p_proposal_id;
  if not found then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  select * into v_ticket from public.tickets where id = v_ticket_id for update;
  select * into v_prop from public.proposals where id = p_proposal_id for update;

  if v_prop.freelancer_id <> p_actor then
    raise exception 'not_proposal_freelancer' using errcode = 'P0001';
  end if;

  -- Idempotent if already accepted and server exists
  if v_prop.status = 'accepted' then
    select id into v_server_id from public.servers where ticket_id = v_ticket.id limit 1;
    if v_server_id is not null then
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind) order by position), '[]'::jsonb)
        into v_channels
        from public.channels
       where server_id = v_server_id;
      return jsonb_build_object(
        'server_id', v_server_id,
        'ticket_id', v_ticket.id,
        'proposal_id', v_prop.id,
        'status', 'accepted',
        'channels', v_channels
      );
    end if;
  end if;

  if v_prop.status <> 'accepted_pending_confirmation' then
    raise exception 'proposal_not_pending_confirmation' using errcode = 'P0001';
  end if;

  if v_ticket.status <> 'open' then
    raise exception 'ticket_not_open' using errcode = 'P0001';
  end if;

  update public.proposals set status = 'accepted', decided_at = now() where id = v_prop.id;
  update public.proposals set status = 'rejected', decided_at = now()
   where ticket_id = v_ticket.id and id <> v_prop.id and status = 'pending';

  update public.tickets
     set status = 'assigned',
         assigned_freelancer_id = v_prop.freelancer_id,
         agreed_price = v_prop.price,
         assigned_at = now()
   where id = v_ticket.id;

  insert into public.servers (ticket_id, name, owner_id, freelancer_id, brief, brief_version, agreed_price, status)
  values (v_ticket.id, v_ticket.title, v_ticket.owner_id, v_prop.freelancer_id, v_ticket.brief, 1, v_prop.price, 'active')
  returning id into v_server_id;

  insert into public.brief_versions (server_id, version, brief, created_by)
  values (v_server_id, 1, v_ticket.brief, v_ticket.owner_id);

  insert into public.channels (server_id, name, kind, position)
  values (v_server_id, 'general', 'general', 0) returning id into v_general;
  insert into public.channels (server_id, name, kind, position)
  values (v_server_id, 'requirements', 'requirements', 1) returning id into v_req;
  insert into public.channels (server_id, name, kind, position)
  values (v_server_id, 'deliverables', 'deliverables', 2) returning id into v_deliv;

  insert into public.messages (channel_id, server_id, kind, content, metadata, pinned)
  values (
    v_req, v_server_id, 'brief', 'Verified project brief (v1)',
    jsonb_build_object('brief', v_ticket.brief, 'version', 1), true
  );
  insert into public.messages (channel_id, server_id, kind, content)
  values (v_general, v_server_id, 'system', 'Project started. Welcome!');

  insert into public.memberships (server_id, user_id, role) values
    (v_server_id, v_ticket.owner_id, 'owner'),
    (v_server_id, v_prop.freelancer_id, 'freelancer');

  if jsonb_typeof(v_ticket.brief -> 'deliverables') = 'array' then
    for v_deliv_rec in select value from jsonb_array_elements(v_ticket.brief -> 'deliverables') loop
      v_pos := v_pos + 1;
      insert into public.milestones (server_id, brief_item_id, title, position, status, created_by)
      values (
        v_server_id,
        v_deliv_rec ->> 'id',
        left(coalesce(nullif(btrim(v_deliv_rec ->> 'title'), ''), 'Deliverable ' || v_pos), 200),
        v_pos,
        'pending',
        v_ticket.owner_id
      );
    end loop;
  end if;

  perform public.recompute_freelancer_stats(v_prop.freelancer_id);

  return jsonb_build_object(
    'server_id', v_server_id,
    'ticket_id', v_ticket.id,
    'proposal_id', v_prop.id,
    'status', 'accepted',
    'channels', jsonb_build_array(
      jsonb_build_object('id', v_general, 'name', 'general',      'kind', 'general'),
      jsonb_build_object('id', v_req,     'name', 'requirements', 'kind', 'requirements'),
      jsonb_build_object('id', v_deliv,   'name', 'deliverables', 'kind', 'deliverables')
    )
  );
end;
$$;

revoke all on function public.confirm_proposal(uuid, uuid) from public, anon, authenticated;

-- 5. Freelancer decline RPC: accepted_pending_confirmation -> rejected (distinct from withdrawn)
create or replace function public.decline_proposal(
  p_proposal_id uuid,
  p_actor       uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_prop   public.proposals%rowtype;
begin
  if p_proposal_id is null or p_actor is null then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  if v_caller is not null and v_caller <> p_actor then
    raise exception 'not_proposal_freelancer' using errcode = 'P0001';
  end if;

  select * into v_prop from public.proposals where id = p_proposal_id for update;
  if not found then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  if v_prop.freelancer_id <> p_actor then
    raise exception 'not_proposal_freelancer' using errcode = 'P0001';
  end if;

  if v_prop.status = 'rejected' then
    return jsonb_build_object('proposal_id', v_prop.id, 'status', 'rejected');
  end if;

  if v_prop.status <> 'accepted_pending_confirmation' then
    raise exception 'proposal_not_pending_confirmation' using errcode = 'P0001';
  end if;

  update public.proposals
     set status = 'rejected',
         decided_at = now(),
         updated_at = now()
   where id = v_prop.id;

  return jsonb_build_object('proposal_id', v_prop.id, 'status', 'rejected');
end;
$$;

revoke all on function public.decline_proposal(uuid, uuid) from public, anon, authenticated;
