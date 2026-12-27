begin;
set local lock_timeout = '3s';
-- Stop registration first. Do not orphan seats or discard consent.
do $$
begin
  if exists (select 1 from registrants r join events e on e.id = r.event_id
             where e.join_mode = 'zoom' and e.slug in ('ailg-l', 'kai-live', 'challenge')) then
    raise exception 'Archive live registrations before rolling back 060';
  end if;
end $$;
delete from live_sessions s using events e where s.event_id = e.id
  and e.join_mode = 'zoom' and e.slug in ('ailg-l', 'kai-live', 'challenge');
delete from events where join_mode = 'zoom' and slug in ('ailg-l', 'kai-live', 'challenge');
do $$
begin
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '060_live_sessions.sql';
  end if;
end $$;
commit;
