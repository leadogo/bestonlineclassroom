set local lock_timeout = '3s';
do $$
begin
  if exists(select from booking_ac) or exists(select from bookings where call_time is not null) then
    raise exception 'Archive and reconcile booking sync state before rollback';
  end if;
end $$;
drop trigger booking_ac_change on bookings;
drop function claim_booking_ac(),queue_booking_ac();
drop table booking_ac;
alter table bookings drop column call_time, drop column call_end, drop column event_slug;
delete from _migrations where name='085_booking_ac.sql';
