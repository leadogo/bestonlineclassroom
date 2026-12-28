begin;
do $$
declare
  e uuid;
  seat uuid;
  job record;
begin
  assert not has_function_privilege('anon','reseat_live_link(text,text)','execute');
  assert not has_function_privilege('authenticated','reseat_live_link(text,text)','execute');
  assert has_function_privilege('service_role','reseat_live_link(text,text)','execute');
  select id into strict e from events where slug='ailg-l';
  -- Make Jan 19 the only running-or-imminent session regardless of the CI clock.
  update live_sessions set starts_at=now()-interval '15 days', ends_at=now()-interval '14 days' where event_id=e;
  insert into registrants(event_id,session_date,token,first_name,email,email_hash,source,zoom_registrant_id,zoom_join_url,sms_consent)
    values(e,'2027-01-05','abcdefghjkmn','Fixture','fixture@example.invalid','hash','test','old','https://zoom.us/w/old',true);
  update live_sessions set starts_at=now()+interval '16 minutes', ends_at=now()+interval '2 hours'
    where event_id=e and session_date='2027-01-19';
  assert not exists(select from reseat_live_link('abcdefghjkmn','qrstuvwxyz23'));
  update live_sessions set starts_at=now()+interval '5 minutes' where event_id=e and session_date='2027-01-19';
  assert not exists(select from reseat_live_link('unknown','qrstuvwxyz23'));
  update registrants set blocked_at=now() where token='abcdefghjkmn';
  assert not exists(select from reseat_live_link('abcdefghjkmn','qrstuvwxyz23'));
  update registrants set blocked_at=null where token='abcdefghjkmn';
  select seat_id into strict seat from reseat_live_link('abcdefghjkmn','qrstuvwxyz23')
    where session_date='2027-01-19' and destination is null;
  assert (select moved_in_at=now() and sms_consent is null and email_hash='hash' from registrants where id=seat);
  select * into strict job from claim_live_zoom(seat);
  assert job.occurrence='1800403200000' and not job.retry;
  assert reserve_zoom_post(seat,job.lease);
  assert (select seat_id=seat from reseat_live_link('abcdefghjkmn','qrstuvwxyz24'));
  assert not exists(select from claim_live_zoom(seat));
  update registrants set zoom_registrant_id='new', zoom_join_url='https://zoom.us/w/new', zoom_retry_at=null where id=seat;
  update live_sessions set starts_at=now()-interval '30 minutes' where event_id=e and session_date='2027-01-19';
  assert (select destination='https://zoom.us/w/new' from reseat_live_link('abcdefghjkmn','qrstuvwxyz25'));
  assert (select zoom_registrant_id='old' and sms_consent from registrants where token='abcdefghjkmn');
  update registrants set blocked_at=now() where id=seat;
  assert not exists(select from reseat_live_link('abcdefghjkmn','qrstuvwxyz26'));
  assert (select count(*)=2 from registrants where event_id=e and email='fixture@example.invalid');
  -- A client wall entry added after registration must also stop the retry worker.
  insert into registrants(event_id,session_date,token,first_name,email,source)
    values(e,'2027-01-05','abcdefghjkm2','Fixture','blocked@example.invalid','site');
  insert into client_wall(client_id,emails) values('fixture',array['blocked@example.invalid']);
  assert not exists(select from reseat_live_link('abcdefghjkm2','qrstuvwxyz27'));
  assert not exists(select from registrants where token='qrstuvwxyz27');
  insert into registrants(event_id,session_date,token,first_name,email,phone,source)
    values(e,'2027-01-05','abcdefghjkm3','Fixture','phone@example.invalid','+1 (202) 555-0101','site');
  insert into client_wall(client_id,phones) values('phone-only',array['2025550101']);
  assert not exists(select from reseat_live_link('abcdefghjkm3','qrstuvwxyz28'));
  assert not exists(select from registrants where email='phone@example.invalid' and session_date='2027-01-19');
end $$;
rollback;
