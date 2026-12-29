begin;
-- Session timezone must not determine the Eastern meeting date.
set local time zone 'Asia/Tokyo';
do $$
declare
  event uuid := (select id from events where slug='challenge');
  reg uuid; seat record; d date; pairs integer := 0;
  bot uuid := gen_random_uuid();
begin
  assert not has_function_privilege('anon','challenge_vip_seat(uuid,date)','execute');
  assert not has_function_privilege('authenticated','challenge_vip_seat(uuid,date)','execute');
  assert has_function_privilege('service_role','challenge_vip_seat(uuid,date)','execute');

  for d in select session_date from live_sessions where event_id=event and extract(isodow from session_date)=1 order by session_date loop
    pairs := pairs + 1;
    reg := gen_random_uuid();
    insert into registrants(event_id,session_date,site_registration_id,token,first_name,email,source) values
      (event,d,reg,'vipfirst'||pairs,'Test','time@example.invalid','test'),
      (event,d+1,null,'vipsecond'||pairs,'Test','time@example.invalid','test');
    select * into strict seat from challenge_vip_seat(reg,d);
    assert seat.day2=d+1 and not seat.purchased;
    assert seat.day2_start=(d+1+time '19:00') at time zone 'America/New_York';
    assert seat.starts_at at time zone 'America/New_York'=d+1+time '20:30';
    assert seat.starts_at+interval '30 minutes'=(select day2_end from challenge_pair(d));
    if d='2027-01-11' then assert seat.starts_at='2027-01-13 01:30Z'; end if;
    if d='2027-03-22' then assert seat.starts_at='2027-03-24 00:30Z'; end if;
    if d='2027-11-15' then assert seat.starts_at='2027-11-17 01:30Z'; end if;
  end loop;
  assert pairs=22;
  -- Moving the public webinar end must not move a VIP reservation.
  update live_sessions set ends_at=ends_at+interval '45 minutes' where event_id=event and session_date=d+1;
  assert (select starts_at=seat.starts_at from challenge_vip_seat(reg,d));
  assert record_challenge_vip('pay_time',to_jsonb(seat)||jsonb_build_object('rid',reg,'seat_date',d,'meeting_id','123456789',
    'occurrence_id','1234','cents',2997,'email','time@example.invalid','buyer','Test'),false);
  assert (select starts_at=seat.starts_at from challenge_vip_rooms where occurrence_id='1234');

  -- Recall can listen from 8:20 PM inclusive until 9 PM exclusive.
  update challenge_vip_rooms set kaitlyn_bot_id=bot, starts_at=now()+interval '10 minutes 1 second';
  assert vip_zoom_room(bot) is null;
  update challenge_vip_rooms set starts_at=now()+interval '10 minutes';
  assert vip_zoom_room(bot)='challenge-vip';
  update challenge_vip_rooms set starts_at=now()-interval '29 minutes 59 seconds';
  assert vip_zoom_room(bot)='challenge-vip';
  update challenge_vip_rooms set starts_at=now()-interval '30 minutes';
  assert vip_zoom_room(bot) is null;
  assert vip_claim_kaitlyn_message(bot,'closed',1) is null;
end $$;
rollback;
