set local lock_timeout = '3s';
do $$ begin
  if exists(select from challenge_vip) or exists(select from challenge_vip_unmatched) then raise exception 'Reconcile VIP payments before rollback'; end if;
end $$;
drop function vip_claim_kaitlyn_message(uuid,text,bigint), vip_reserve_kaitlyn_reply(uuid,text), vip_zoom_room(uuid);
drop trigger open_vip_room on challenge_vip;
drop function open_vip_room();
drop table vip_zoom_messages,vip_zoom_posts,challenge_vip_rooms;
drop function record_challenge_vip(text,jsonb,boolean), challenge_vip_seat(uuid,date);
drop table challenge_vip, challenge_vip_unmatched;
