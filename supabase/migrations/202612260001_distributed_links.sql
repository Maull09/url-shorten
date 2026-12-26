begin;

alter table public.links add column generation uuid not null default gen_random_uuid();

create table public.link_creation_requests (
  request_key uuid primary key,
  request_digest text not null,
  code text not null,
  created_at timestamptz not null
);

create function public.create_link_once(
  request_key uuid, request_digest text, candidate_code text, destination text
) returns table (code text, target_url text, created_at timestamptz)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  previous public.link_creation_requests%rowtype;
  created public.links%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(request_key::text, 341));
  select * into previous from public.link_creation_requests r where r.request_key = $1;
  if found then
    if previous.request_digest <> $2 then
      raise exception using errcode = 'PT409', message = 'idempotency_conflict';
    end if;
    return query select previous.code, destination, previous.created_at;
    return;
  end if;

  insert into public.links as l (code, target_url)
  values (candidate_code, destination) returning l.* into created;

  insert into public.link_creation_requests values ($1, $2, created.code, created.created_at);
  return query select created.code, created.target_url, created.created_at;
end;
$$;

create table public.click_outbox (
  event_id uuid primary key default gen_random_uuid(),
  code text not null,
  generation uuid not null,
  occurred_at timestamptz not null default clock_timestamp(),
  available_at timestamptz not null default clock_timestamp(),
  attempts integer not null default 0
);
create index click_outbox_ready on public.click_outbox (available_at, event_id);

create function public.enqueue_link_click(link_code text, link_generation uuid)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with queued as (
    insert into public.click_outbox (code, generation)
    select code, generation from public.links where code = link_code and generation = link_generation
    returning event_id
  )
  select exists (select 1 from queued);
$$;

create function public.claim_link_click()
returns table (event_id uuid, code text, occurred_at timestamptz, attempt integer)
language sql
security invoker
set search_path = ''
as $$
  with candidate as (
    select o.event_id from public.click_outbox o
    where o.available_at <= clock_timestamp()
    order by o.available_at, o.event_id
    limit 1 for update skip locked
  )
  update public.click_outbox o
  set attempts = o.attempts + 1,
      available_at = clock_timestamp() + make_interval(secs => 15 * (1 << least(o.attempts, 4)))
  from candidate c where o.event_id = c.event_id
  returning o.event_id, o.code, o.occurred_at, o.attempts;
$$;

create function public.complete_link_click(click_id uuid, claimed_attempt integer)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  completed public.click_outbox%rowtype;
begin
  delete from public.click_outbox o
  where o.event_id = click_id and o.attempts = claimed_attempt
  returning o.* into completed;
  if not found then return false; end if;

  update public.links
  set visit_count = visit_count + 1
  where code = completed.code and generation = completed.generation;
  return true;
end;
$$;

alter table public.link_creation_requests enable row level security;
alter table public.click_outbox enable row level security;
revoke all on public.link_creation_requests, public.click_outbox from public, anon, authenticated, service_role;
grant select, insert on public.link_creation_requests to service_role;
grant select, insert, update, delete on public.click_outbox to service_role;

revoke all on function public.create_link_once(uuid, text, text, text),
  public.enqueue_link_click(text, uuid), public.claim_link_click(),
  public.complete_link_click(uuid, integer) from public, anon, authenticated;
grant execute on function public.create_link_once(uuid, text, text, text),
  public.enqueue_link_click(text, uuid), public.claim_link_click(),
  public.complete_link_click(uuid, integer) to service_role;

commit;
