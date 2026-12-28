begin;
do $$
declare
  signature text;
  signup jsonb;
  seat record;
  alias_id uuid := gen_random_uuid();
begin
  foreach signature in array array['challenge_pair(date)','challenge_register_live(jsonb)','challenge_live_link(text,boolean)',
      'challenge_claim_live_zoom(uuid)','challenge_save_live_answer(text,text)'] loop
    assert not has_function_privilege('anon',signature,'execute');
    assert not has_function_privilege('authenticated',signature,'execute');
    assert has_function_privilege('service_role',signature,'execute');
  end loop;
  assert (select starts_at='2027-01-12 00:00Z' and day2_end='2027-01-13 02:00Z' from challenge_pair('2027-01-11'));
  update live_sessions set starts_at=now()-interval '2 days', ends_at=now()-interval '1 day';
  update live_sessions set starts_at=now()+(session_date-'2027-01-10')*interval '1 day',
    ends_at=now()+(session_date-'2027-01-10')*interval '1 day'+interval '2 hours'
    where session_date in ('2027-01-11','2027-01-12','2027-01-25','2027-01-26');
  update live_sessions set status='Vacation' where session_date='2027-01-12';
  assert (select seat_date='2027-01-25' from challenge_pair());
  update live_sessions set status=default where session_date='2027-01-12';
  signup := jsonb_build_object('site_registration_id',gen_random_uuid(),'token','abcdefghjkm2','day2_token','abcdefghjkm3',
    'first_name','Fixture','source','test','email','same@example.invalid','email_hash','test','sms_consent',false,'attribution','{}'::jsonb);
  select * into strict seat from challenge_register_live(signup);
  assert seat.created and seat.day2_created and seat.seat_date='2027-01-11' and seat.seat_id<>seat.day2_id;
  assert (select seat_id=seat.seat_id and not created and not day2_created from
    challenge_register_live(signup || jsonb_build_object('site_registration_id',alias_id)));
  assert (select registrant_id=seat.seat_id from live_registration_aliases where site_registration_id=alias_id);
  begin
    perform register_live(signup);
    raise exception 'Cross-event registration ID accepted';
  exception when sqlstate 'PT422' then null;
  end;
  assert not exists(select from claim_live_zoom(seat.seat_id));
  assert not exists(select from kai_claim_live_zoom(seat.day2_id));
  assert (select webinar='85742914769' and occurrence='1799712000000' from challenge_claim_live_zoom(seat.seat_id));
  assert (select occurrence='1799798400000' from challenge_claim_live_zoom(seat.day2_id));
  assert challenge_save_live_answer(seat.seat_token,'buyers');
  assert not save_live_answer(seat.seat_token,'buyers') and not kai_save_live_answer(seat.seat_token,'buyers');
  update registrants set zoom_join_url='https://zoom.us/w/'||session_date,zoom_registrant_id='fixture'||session_date
    where id in (seat.seat_id,seat.day2_id);
  assert (select destination='https://zoom.us/w/2027-01-11' from challenge_live_link(seat.seat_token,true));
  update live_sessions set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where session_date=seat.seat_date;
  assert (select seat_date='2027-01-25' from challenge_pair());
  assert (select seat_id=seat.seat_id from challenge_register_live(signup));
  assert (select seat_id=seat.seat_id and destination is null from challenge_live_link(seat.seat_token));
  assert (select destination='https://zoom.us/w/2027-01-12' from challenge_live_link(seat.seat_token,true));
  update registrants set blocked_at=now() where id=seat.day2_id;
  assert not exists(select from challenge_live_link(seat.seat_token,true));
end $$;
rollback;
