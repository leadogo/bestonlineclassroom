-- Turn off kai_control_enabled first. Preserve every press and result in 069.
begin;
set local lock_timeout = '3s';
drop function public.kai_claim_live_send(uuid,date,uuid,text,text,uuid[],boolean,integer,boolean,uuid);
delete from public._migrations where name='074_kai_control.sql';
commit;
