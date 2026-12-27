begin;
set local lock_timeout = '3s';
-- Turn off live events first. Only short-lived recovery counters are lost.
drop function allow_live_recovery(text, text);
drop table live_link_limits;
drop function live_link(text, boolean);
do $$ begin
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '061_live_links.sql';
  end if;
end $$;
commit;
