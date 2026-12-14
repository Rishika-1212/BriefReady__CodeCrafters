-- =============================================================================
-- 015_confirmation_window_and_expiry.sql
-- 72-hour mutual acceptance confirmation window + automatic expiry.
-- =============================================================================

alter table public.proposals
  add column if not exists accepted_at timestamptz,
  add column if not exists confirmation_expires_at timestamptz;

create index if not exists proposals_pending_expiry_idx
  on public.proposals (confirmation_expires_at)
  where status = 'accepted_pending_confirmation';

-- Update accept_proposal to record accepted_at and confirmation_expires_at (72h)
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
  v_caller     uuid := auth.uid();
  v_ticket_id  uuid;
  v_ticket     public.tickets%rowtype;
  v_prop       public.proposals%rowtype;
  v_now        timestamptz := now();
  v_expires_at timestamptz;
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

  -- Expire any timed-out pending confirmation on this ticket before checking eligibility
  update public.proposals
     set status = 'expired',
         decided_at = v_now,
         updated_at = v_now
   where ticket_id = v_ticket.id
     and status = 'accepted_pending_confirmation'
     and confirmation_expires_at is not null
     and confirmation_expires_at <= v_now;

  select * into v_prop from public.proposals where id = p_proposal_id for update;

  if v_prop.status = 'accepted_pending_confirmation' then
    return jsonb_build_object(
      'server_id', null,
      'ticket_id', v_ticket.id,
      'proposal_id', v_prop.id,
      'status', 'accepted_pending_confirmation',
      'accepted_at', v_prop.accepted_at,
      'confirmation_expires_at', v_prop.confirmation_expires_at,
      'channels', '[]'::jsonb
    );
  end if;

  if v_ticket.status <> 'open' then
    raise exception 'ticket_not_open' using errcode = 'P0001';
  end if;

  if v_prop.status <> 'pending' then
    raise exception 'proposal_not_pending' using errcode = 'P0001';
  end if;

  v_expires_at := v_now + interval '72 hours';

  update public.proposals
     set status = 'accepted_pending_confirmation',
         accepted_at = v_now,
         confirmation_expires_at = v_expires_at,
         updated_at = v_now
   where id = v_prop.id;

  return jsonb_build_object(
    'server_id', null,
    'ticket_id', v_ticket.id,
    'proposal_id', v_prop.id,
    'status', 'accepted_pending_confirmation',
    'accepted_at', v_now,
    'confirmation_expires_at', v_expires_at,
    'channels', '[]'::jsonb
  );
end;
$$;

revoke all on function public.accept_proposal(uuid, uuid) from public, anon, authenticated;

-- Update confirm_proposal to enforce 72h expiry atomically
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
  v_now       timestamptz := now();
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
        'accepted_at', v_prop.accepted_at,
        'confirmation_expires_at', v_prop.confirmation_expires_at,
        'channels', v_channels
      );
    end if;
  end if;

  if v_prop.status = 'accepted_pending_confirmation'
     and v_prop.confirmation_expires_at is not null
     and v_prop.confirmation_expires_at <= v_now then
    update public.proposals
       set status = 'expired',
           decided_at = v_now,
           updated_at = v_now
     where id = v_prop.id;
    raise exception 'confirmation_window_expired' using errcode = 'P0001';
  end if;

  if v_prop.status <> 'accepted_pending_confirmation' then
    raise exception 'proposal_not_pending_confirmation' using errcode = 'P0001';
  end if;

  if v_ticket.status <> 'open' then
    raise exception 'ticket_not_open' using errcode = 'P0001';
  end if;

  update public.proposals set status = 'accepted', decided_at = v_now where id = v_prop.id;
  update public.proposals set status = 'rejected', decided_at = v_now
   where ticket_id = v_ticket.id and id <> v_prop.id and status = 'pending';

  update public.tickets
     set status = 'assigned',
         assigned_freelancer_id = v_prop.freelancer_id,
         agreed_price = v_prop.price,
         assigned_at = v_now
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
    'accepted_at', v_prop.accepted_at,
    'confirmation_expires_at', v_prop.confirmation_expires_at,
    'channels', jsonb_build_array(
      jsonb_build_object('id', v_general, 'name', 'general',      'kind', 'general'),
      jsonb_build_object('id', v_req,     'name', 'requirements', 'kind', 'requirements'),
      jsonb_build_object('id', v_deliv,   'name', 'deliverables', 'kind', 'deliverables')
    )
  );
end;
$$;

revoke all on function public.confirm_proposal(uuid, uuid) from public, anon, authenticated;

-- Scheduled expiry helper for background worker
create or replace function public.expire_pending_proposal_confirmations()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  with expired as (
    update public.proposals
       set status = 'expired',
           decided_at = now(),
           updated_at = now()
     where status = 'accepted_pending_confirmation'
       and confirmation_expires_at is not null
       and confirmation_expires_at <= now()
    returning id
  )
  select count(*) into v_count from expired;
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.expire_pending_proposal_confirmations() from public, anon, authenticated;
