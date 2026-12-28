begin;
do $$
declare
  e uuid := (select id from events where slug='ailg-l');
  d date := '2027-01-05';
  admin_id uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  job uuid;
  first_press timestamptz;
begin
  assert not has_table_privilege('anon','live_control_presses','select');
  assert not has_function_privilege('authenticated','claim_live_send(uuid,date,uuid,text,text,uuid[])','execute');
  assert not has_function_privilege('anon','live_send_allowed(uuid,uuid,text)','execute');
  assert has_function_privilege('service_role','claim_live_send(uuid,date,uuid,text,text,uuid[])','execute');
  assert not has_column_privilege('service_role','live_control_presses','recipients','update');
  insert into auth.users values (admin_id);
  insert into team_members(id,email,display_name,role) values (admin_id,'admin@example.invalid','Desk','moderator');
  update live_sessions set zoom_starts_at=now()-interval '1 minute',zoom_ends_at=now()+interval '1 hour',
    kaitlyn_bot_id=gen_random_uuid() where event_id=e and session_date in (d,d+14);
  insert into registrants(id,event_id,session_date,token,first_name,email,phone,sms_consent) values
    (a,e,d,'control-a','A','a@example.invalid','4035550101',true),
    (b,e,d,'control-b','B','b@example.invalid','4035550102',true),
    (c,e,d+14,'control-c','C','a@example.invalid','4035550101',true);
  insert into live_attendance_events(event_id,session_date,registrant_id,participant_key,kind,occurred_at,event_ts)
    values(e,d,a,'device','join',now(),1),(e,d+14,c,'next','join',now(),1);
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[a]) is null;
  update team_members set role='admin' where id=admin_id;
  assert claim_live_send(e,d,admin_id,'remove','bot','{}') is not null;
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[c]) is null;
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[a,b]) is null;
  assert claim_live_send(e,d,admin_id,'rejoin','zoom',array[a]) is null;
  assert claim_live_send(e,d,admin_id,'rejoin','clicks',array[b]) is null;
  update live_sessions set zoom_starts_at=now()-interval '15 minutes' where event_id=e and session_date=d;
  assert claim_live_send(e,d,admin_id,'rejoin','zoom',array[b]) is null;
  update live_sessions set zoom_starts_at=now()-interval '1 minute' where event_id=e and session_date=d;
  job := claim_live_send(e,d,admin_id,'rejoin','zoom',array[b]);
  assert live_send_allowed(job,b,'+14035550102');
  insert into live_attendance_events(event_id,session_date,registrant_id,participant_key,kind,occurred_at,event_ts)
    values(e,d,b,'late','join',now(),2);
  assert not live_send_allowed(job,b,'+14035550102');
  update registrants set source='test' where id=a;
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[a]) is null;
  update registrants set source='site',blocked_at=now() where id=a;
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[a]) is null;
  update registrants set blocked_at=null,sms_consent=false where id=a;
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[a]) is null;
  update registrants set sms_consent=true where id=a;
  job := claim_live_send(e,d,admin_id,'booking','zoom',array[a]);
  assert live_send_allowed(job,a,'+14035550101');
  assert not live_send_allowed(job,a,'+14035550102');
  insert into sms_opt_outs(phone_e164,source) values ('+14035550101','manual');
  assert not live_send_allowed(job,a,'+14035550101');
  assert claim_live_send(e,d+14,admin_id,'booking','zoom',array[c]) is null;
  delete from sms_opt_outs where phone_e164='+14035550101';
  update live_control_presses set accepted=1,chat='posted' where id=job and actor_name='Desk' returning pressed_at into first_press;
  assert not live_send_allowed(job,a,'+14035550101');
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[a,b]) is null;
  update registrants set phone='+1 (403) 555-0101' where id=b;
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[b]) is null;
  update registrants set phone='4035550102' where id=b;
  assert claim_live_send(e,d+14,admin_id,'booking','zoom',array[c]) is not null;
  insert into live_attendance_events(event_id,session_date,registrant_id,participant_key,kind,occurred_at,event_ts)
    values(e,d,null,'late','leave',now(),2);
  assert claim_live_send(e,d,admin_id,'booking','zoom',array[b]) is null;
  insert into link_clicks(event_id,session_date,registrant_id,path,outcome,bot) values(e,d,b,'zoom','live',true);
  assert claim_live_send(e,d,admin_id,'booking','clicks',array[b]) is null;
  update link_clicks set bot=false where registrant_id=b;
  assert claim_live_send(e,d,admin_id,'booking','clicks',array[b]) is not null;
  assert (select min(pressed_at)=first_press from live_control_presses where event_id=e and session_date=d and action='booking');
end $$;
rollback;
