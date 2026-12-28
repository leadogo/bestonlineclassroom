begin;
set local lock_timeout = '3s';
lock table live_sessions, live_control_presses, live_control_results in access exclusive mode;
do $$ begin
  if exists (select from live_control_presses) or exists (select from live_sessions where kaitlyn_bot_id is not null) then
    raise exception 'Archive and clear control history and bot IDs before rolling back 069';
  end if;
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name='069_live_control.sql';
  end if;
end $$;
drop function live_send_allowed(uuid,uuid,text);
drop function claim_live_send(uuid,date,uuid,text,text,uuid[],boolean,integer);
drop function live_phone_seen(uuid,date,uuid,text);
drop table live_control_results;
drop table live_control_presses;
alter table live_sessions drop column kaitlyn_bot_id;
commit;
