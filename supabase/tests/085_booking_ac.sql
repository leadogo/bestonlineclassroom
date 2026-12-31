begin;
do $$
declare
  eid uuid := (select id from events where slug='ailg-l');
  job booking_ac;
begin
  if has_table_privilege('anon','booking_ac','select') or
    has_function_privilege('authenticated','claim_booking_ac()','execute') then raise exception 'browser access'; end if;
  insert into bookings(external_id,event_id,session_date,email,booked_at)
    values('a',eid,'2027-01-05','Jane@example.invalid','2027-01-06T01:00Z');
  if exists(select from claim_booking_ac()) then raise exception 'legacy payload guessed a date'; end if;
  update bookings set call_time='2027-01-07T17:00Z',event_slug='demo' where external_id='a';
  select * into strict job from claim_booking_ac();
  if job.email <> 'jane@example.invalid' or job.phase <> 'booked' or exists(select from claim_booking_ac()) then
    raise exception 'incorrect claim or duplicate lease'; end if;
  update booking_ac set phase='done',due_at=now()+interval '1 day',lease_until=null;
  update bookings set status='scheduled' where external_id='a';
  if exists(select from claim_booking_ac()) then raise exception 'duplicate webhook reset the clock'; end if;
  update bookings set status='rescheduled',call_time='2027-01-09T17:00Z' where external_id='a';
  select * into strict job from claim_booking_ac();
  if job.phase <> 'booked' or job.revision <> 2 then raise exception 'reschedule missed'; end if;
  insert into bookings(external_id,event_id,session_date,email,booked_at,call_time,event_slug)
    values('b',eid,'2027-01-05','jane@example.invalid','2027-01-06T02:00Z','2027-01-10T17:00Z','second');
  update bookings set status='cancelled' where external_id='a';
  if exists(select from claim_booking_ac()) then raise exception 'concurrent write'; end if;
  update booking_ac set lease_until=null;
  select * into strict job from claim_booking_ac();
  if job.cancelled or job.event_slug <> 'second' then raise exception 'stale cancellation'; end if;
  update bookings set status='canceled',email=null where external_id='b';
  update booking_ac set lease_until=null;
  select * into strict job from claim_booking_ac();
  if not job.cancelled then raise exception 'missed cancellation'; end if;
  update booking_ac set lease_until=null,due_at=null;
  update bookings set status='scheduled',email='jane@example.invalid' where external_id='b';
  if exists(select from claim_booking_ac()) then raise exception 'resurrected cancelled call'; end if;
end $$;
rollback;
