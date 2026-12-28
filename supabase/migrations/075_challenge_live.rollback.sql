-- Turn challenge_live_enabled off first. Keep both seats and consent history.
begin;
set local lock_timeout = '3s';
drop function public.challenge_save_live_answer(text,text);
drop function public.challenge_claim_live_zoom(uuid);
drop function public.challenge_live_link(text,boolean);
drop function public.challenge_register_live(jsonb);
drop function public.challenge_pair(date);
delete from public._migrations where name='075_challenge_live.sql';
commit;
