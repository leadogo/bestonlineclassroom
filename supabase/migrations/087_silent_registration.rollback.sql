-- Disable the switches and drain workers first. Never convert pending seats
-- into registrations by removing their flag.
set local lock_timeout = '3s';
do $$
declare v text := rtrim(pg_get_viewdef('public.registrant_outcomes'::regclass), E'; \n');
begin
  if exists(select from registrants where silent) then
    raise exception 'Archive and remove silent reservations before rollback';
  end if;
  if v not like '%WHERE (NOT r.silent)' then raise exception 'Check registrant_outcomes before rollback'; end if;
  execute 'create or replace view public.registrant_outcomes as ' || left(v,-length('WHERE (NOT r.silent)'));
end $$;
drop function recording_seat(text,jsonb,date,text);
drop index if exists registrant_recording_identity;
alter table registrants drop column silent;
delete from _migrations where name='087_silent_registration.sql';
drop function register_invited_live(text,text,text[]);
drop function claim_invitation_confirmation(uuid);
drop table invitation_confirmations;
drop function resolve_invitation(text,text),save_invitations(jsonb);
drop table invitation_attempts,invitation_links;
drop table invitation_sweep;
