begin;
set local lock_timeout = '3s';
lock table live_attendance_events in access exclusive mode;
do $$ begin
  if exists (select from live_attendance_events) then
    raise exception 'Archive and clear attendance events before rolling back 068';
  end if;
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '068_live_attendance.sql';
  end if;
end $$;
drop function record_live_attendance(text,text,text,text,timestamptz,bigint,text,text,text,text);
drop table live_attendance_events;
commit;
