begin;
set local lock_timeout = '3s';
do $$ begin
  if exists (select 1 from events where pitch_at_seconds is not null) then
    raise exception 'Archive and clear pitch times before rolling back 065';
  end if;
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '065_live_pitch.sql';
  end if;
end $$;
alter table events drop column pitch_at_seconds;
commit;
