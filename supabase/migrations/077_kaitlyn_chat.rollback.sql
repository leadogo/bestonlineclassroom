begin;
set local lock_timeout = '3s';
lock table kaitlyn_zoom_messages in access exclusive mode;
do $$ begin
  if exists(select from kaitlyn_zoom_messages) then
    raise exception 'Archive Zoom message receipts before rollback';
  end if;
end $$;
drop function reserve_kaitlyn_reply(uuid,text), claim_kaitlyn_message(uuid,text,bigint), kaitlyn_zoom_room(uuid);
drop table kaitlyn_zoom_messages;
delete from _migrations where name='077_kaitlyn_chat.sql';
commit;
