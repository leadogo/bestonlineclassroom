-- Disable Zoom and restore the 077 webhook before rollback. Preserve all message IDs and reply reservations.
begin;
set local lock_timeout = '3s';
lock table kaitlyn_zoom_messages in access exclusive mode;
do $$ begin
  if exists(select from kaitlyn_zoom_messages where desk_retry) then
    raise exception 'Reconcile pending Zoom desk deliveries before rollback';
  end if;
end $$;
create or replace function claim_kaitlyn_message(p_bot uuid, p_message text, p_participant bigint) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  room text := kaitlyn_zoom_room(p_bot);
begin
  if room is null then return null; end if;
  insert into kaitlyn_zoom_messages(bot_id,message_id,participant) values (p_bot,p_message,p_participant)
    on conflict do nothing;
  if found then return room; end if;
  return null;
end $$;
alter table kaitlyn_zoom_messages drop column desk_retry, drop column created_at;
delete from _migrations where name='078_kaitlyn_intake.sql';
commit;
