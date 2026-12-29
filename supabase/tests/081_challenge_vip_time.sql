begin;
-- Session timezone must not determine the Eastern meeting date.
set local time zone 'Asia/Tokyo';
do $$
declare
  event uuid := (select id from events where slug='challenge');
  pair record; source jsonb; settings jsonb; target date;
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
    select * into strict pair from challenge_pair(d);
    assert pair.starts_at=(d+time '19:00') at time zone 'America/New_York';
    assert pair.ends_at=pair.starts_at+interval '120 minutes';
    assert pair.day2_start=seat.day2_start;
    assert pair.day2_end=pair.day2_start+interval '90 minutes';
    assert pair.day2_end=seat.starts_at;
    assert (select coalesce(zoom_ends_at,ends_at)=seat.starts_at
            from live_sessions where event_id=event and session_date=d+1);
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

  -- 067 sync always writes a 120-minute advertised window. Exercise a repeat
  -- sync with both legacy and corrected Zoom responses, even after 2027.
  target := make_date(greatest(2027,extract(year from now())::int+1),1,12);
  update live_sessions set session_date=target, starts_at=now()+interval '1 day', ends_at=now()+interval '2 days'
    where event_id=event and session_date='2027-01-12';
  select jsonb_agg(jsonb_build_object('slug',slug,'pitch_offset_min',65)) into settings
    from events where slug in ('ailg-l','kai-live','challenge');
  select jsonb_build_object('slug','challenge','zoom_webinar_id','85742914769','zoom_occurrence_id',zoom_occurrence_id,
    'date',target,'start_et','19:00','session','d2','status','On',
    'zoom_starts_at',(target+time '19:00') at time zone 'America/New_York') into source
    from live_sessions where event_id=event and session_date=target;
  foreach source in array array[
    source||jsonb_build_object('zoom_ends_at',(target+time '21:00') at time zone 'America/New_York'),
    source||jsonb_build_object('zoom_ends_at',(target+time '20:30') at time zone 'America/New_York')
  ] loop
    assert sync_live_directory(settings,jsonb_build_array(source))=1;
    assert (select ends_at=starts_at+interval '90 minutes' and zoom_ends_at=ends_at
      and (directory->>'zoom_ends_at')::timestamptz=(source->>'zoom_ends_at')::timestamptz
      from live_sessions where event_id=event and session_date=target);
  end loop;

  -- Kaitlyn stops taking public Day 2 messages at the handoff, including
  -- when the cached Zoom occurrence still reports two hours.
  update live_sessions set kaitlyn_bot_id=bot, starts_at=now()-interval '90 minutes'+interval '1 second',
    ends_at=now()+interval '30 minutes 1 second', zoom_starts_at=now()-interval '90 minutes'+interval '1 second',
    zoom_ends_at=now()+interval '30 minutes 1 second' where event_id=event and session_date=target;
  assert kaitlyn_zoom_room(bot)='challenge';
  update live_sessions set starts_at=now()-interval '90 minutes', ends_at=now()+interval '30 minutes',
    zoom_starts_at=now()-interval '90 minutes', zoom_ends_at=now()+interval '30 minutes'
    where event_id=event and session_date=target;
  assert kaitlyn_zoom_room(bot) is null;
  assert claim_kaitlyn_message(bot,'closed',1) is null;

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
