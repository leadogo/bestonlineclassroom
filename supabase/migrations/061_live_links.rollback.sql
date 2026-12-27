begin;
set local lock_timeout = '3s';
-- Turn off live events first. Only short-lived recovery counters are lost.
do $$ begin
  if exists (select 1 from live_sessions where recording_url is not null) then
    raise exception 'Archive and clear live recording URLs before rolling back 061';
  end if;
end $$;
alter table live_sessions drop column recording_url;
drop function allow_live_recovery(text, text);
drop table live_link_limits;
drop function live_link(text, boolean);
do $$ begin
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '061_live_links.sql';
  end if;
end $$;
commit;
