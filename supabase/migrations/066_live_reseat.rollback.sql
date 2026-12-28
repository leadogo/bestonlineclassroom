begin;
set local lock_timeout = '3s';
-- Keep all registrations, including seats already claimed through old links.
drop function reseat_live_link(text, text);
do $$ begin
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '066_live_reseat.sql';
  end if;
end $$;
commit;
