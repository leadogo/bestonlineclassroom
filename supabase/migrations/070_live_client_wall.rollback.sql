begin;
set local lock_timeout = '3s';

-- Older syncs would re-wall eligible live clients. Require explicit review
-- before restoring that behavior or discarding the phone exemptions.
lock table public.live_test_phones, public.registrants in share row exclusive mode;
do $$ begin
  if exists (select from public.live_test_phones) then
    raise exception 'Archive and clear LIVE_TEST_PHONES before rolling back 070';
  end if;
  if exists (select from public.registrants r join public.events e on e.id = r.event_id
             where e.join_mode = 'zoom' and r.blocked_at is null and r.source <> 'test'
               and client_wall_hit(r.email, r.email_hash, r.phone)) then
    raise exception 'Reconcile unblocked Zoom clients before rolling back 070';
  end if;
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
  if position(current_rule in definition) = 0 then
    raise exception 'Unexpected reseat_live_link definition, check 066/067 before rolling back 070';
  end if;
  execute replace(definition, current_rule, prior);
end $$;

create or replace function client_wall_hit(raw_email text, raw_hash text, raw_phone text) returns boolean language plpgsql stable as $$
declare
  e text := lower(trim(coalesce(raw_email, '')));
  h text := lower(trim(coalesce(raw_hash, '')));
  d text := regexp_replace(coalesce(raw_phone, ''), '\D', '', 'g');
  p text := case when length(d) >= 10 then right(d, 10) else '' end;
  l text := coalesce(client_wall_free_local(raw_email), '');
begin
  if e = '' and h = '' and p = '' then return false; end if;
  if e <> '' and exists (select 1 from team_members t where lower(t.email) = e) then return false; end if;
  return exists (
    select 1 from client_wall w
    where w.released_at is null
      and ((e <> '' and w.emails @> array[e]) or (h <> '' and w.email_hashes @> array[h]) or (p <> '' and w.phones @> array[p]) or (l <> '' and w.free_locals @> array[l]))
  );
end $$;

create or replace function registrants_client_wall() returns trigger language plpgsql as $$
begin
  if new.blocked_at is null and coalesce(new.source, '') <> 'test' and client_wall_hit(new.email, new.email_hash, new.phone) then
    new.blocked_at := now();
    new.block_reason := 'client';
  end if;
  return new;
exception when others then
  return new;
end $$;

create or replace function client_wall_apply(cap int default 300) returns jsonb language plpgsql as $$
declare would int; flagged int; released int;
begin
  select count(*) into would from registrants r
   where r.blocked_at is null and coalesce(r.source, '') <> 'test' and client_wall_hit(r.email, r.email_hash, r.phone);
  if would > cap then return jsonb_build_object('error', 'cap', 'would_flag', would, 'cap', cap); end if;
  update registrants r set blocked_at = now(), block_reason = 'client'
   where r.blocked_at is null and coalesce(r.source, '') <> 'test' and client_wall_hit(r.email, r.email_hash, r.phone);
  get diagnostics flagged = row_count;
  update registrants r set blocked_at = null, block_reason = null
   where r.block_reason = 'client' and not client_wall_hit(r.email, r.email_hash, r.phone);
  get diagnostics released = row_count;
  return jsonb_build_object('flagged', flagged, 'released', released);
end $$;

drop function public.is_live_test_phone(text);
drop table public.live_test_phones;
do $$ begin
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '070_live_client_wall.sql';
  end if;
end $$;
commit;
