-- Disable kai_live_enabled first. Retain all existing seats, consent and leases.
begin;
set local lock_timeout = '3s';
drop function public.kai_reseat_live_link(text,text);
drop function public.kai_save_live_answer(text,text);
drop function public.kai_claim_live_zoom(uuid);
drop function public.kai_live_link(text,boolean);
drop function public.kai_register_live(jsonb);
delete from public._migrations where name='072_kai_live.sql';
commit;
