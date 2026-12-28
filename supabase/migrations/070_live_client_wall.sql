set local lock_timeout = '3s';

-- The migration runner copies LIVE_TEST_PHONES from the trusted environment.
-- Never infer an exemption from a signup flag, request header or wall snapshot.
create table live_test_phones (
  phone text primary key check (phone ~ '^\+1[0-9]{10}$')
);
alter table live_test_phones enable row level security;
revoke all on live_test_phones from public, anon, authenticated;
grant select on live_test_phones to service_role;

create function is_live_test_phone(raw_phone text) returns boolean
language sql stable security invoker set search_path = public, pg_temp as $$
  select exists (
    select from live_test_phones where phone = case
      when digits ~ '^[0-9]{10}$' then '+1' || digits
      when digits ~ '^1[0-9]{10}$' then '+' || digits end
  ) from (select regexp_replace(raw_phone, '[^0-9]', '', 'g') as digits) p
$$;
revoke all on function is_live_test_phone(text) from public, anon, authenticated;
grant execute on function is_live_test_phone(text) to service_role;

-- Keep 047 identity matching and the team exemption. A listed number wins
-- even on an email, hash or look-alike match.
create or replace function client_wall_hit(raw_email text, raw_hash text, raw_phone text) returns boolean language plpgsql stable as $$
declare
  e text := lower(trim(coalesce(raw_email, '')));
  h text := lower(trim(coalesce(raw_hash, '')));
  d text := regexp_replace(coalesce(raw_phone, ''), '\D', '', 'g');
  p text := case when length(d) >= 10 then right(d, 10) else '' end;
  l text := coalesce(client_wall_free_local(raw_email), '');
begin
  if raw_phone is not null and public.is_live_test_phone(raw_phone) then return false; end if;
  if e = '' and h = '' and p = '' then return false; end if;
  if e <> '' and exists (select 1 from team_members t where lower(t.email) = e) then return false; end if;
  return exists (
    select 1 from client_wall w
    where w.released_at is null
      and ((e <> '' and w.emails @> array[e]) or (h <> '' and w.email_hashes @> array[h]) or (p <> '' and w.phones @> array[p]) or (l <> '' and w.free_locals @> array[l]))
  );
end $$;

-- Never clear a block at insert. Recorded rows (including NULL join_mode)
-- retain the original trigger and its fail-open behavior on a lookup error.
create or replace function registrants_client_wall() returns trigger language plpgsql as $$
begin
  if new.blocked_at is null and coalesce(new.source, '') <> 'test'
     and not exists (select from public.events where id = new.event_id and join_mode = 'zoom')
     and client_wall_hit(new.email, new.email_hash, new.phone) then
    new.blocked_at := now();
    new.block_reason := 'client';
  end if;
  return new;
exception when others then
  return new;
end $$;

-- Exclude Zoom from all three passes, even releases. Main handles the two
-- previously walled live seats separately after review.
create or replace function client_wall_apply(cap int default 300) returns jsonb language plpgsql as $$
declare would int; flagged int; released int;
begin
  select count(*) into would from registrants r join public.events e on e.id = r.event_id
   where e.join_mode is distinct from 'zoom'
     and r.blocked_at is null and coalesce(r.source, '') <> 'test' and client_wall_hit(r.email, r.email_hash, r.phone);
  if would > cap then return jsonb_build_object('error', 'cap', 'would_flag', would, 'cap', cap); end if;
  update registrants r set blocked_at = now(), block_reason = 'client'
    from public.events e
   where e.id = r.event_id and e.join_mode is distinct from 'zoom'
     and r.blocked_at is null and coalesce(r.source, '') <> 'test' and client_wall_hit(r.email, r.email_hash, r.phone);
  get diagnostics flagged = row_count;
  update registrants r set blocked_at = null, block_reason = null
    from public.events e
   where e.id = r.event_id and e.join_mode is distinct from 'zoom'
     and r.block_reason = 'client' and not client_wall_hit(r.email, r.email_hash, r.phone);
  get diagnostics released = row_count;
  return jsonb_build_object('flagged', flagged, 'released', released);
end $$;

-- Both 066 and MAR-54's 067 own the schedule logic. Preserve the installed
-- version, its row locks and grants. Refuse an unexpected function body.
do $$
declare
  definition text := pg_get_functiondef('public.reseat_live_link(text,text)'::regprocedure);
  prior text := $old$  -- The new seat does not carry the phone, so the insert trigger alone
  -- cannot catch a phone-only block added after the original registration.
  if client_wall_hit(original.email, original.email_hash, original.phone) then return; end if;$old$;
  current_rule text := '  -- MAR-80: live_link already requires an unblocked Zoom seat.';
begin
  if position(prior in definition) = 0 then
    raise exception 'Unexpected reseat_live_link definition, check 066/067 before applying 070';
  end if;
  execute replace(definition, prior, current_rule);
end $$;
