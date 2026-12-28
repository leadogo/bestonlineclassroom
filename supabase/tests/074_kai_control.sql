begin;
do $$
declare
  fn text := 'kai_claim_live_send(uuid,date,uuid,text,text,uuid[],boolean,integer,boolean,uuid)';
  e uuid := (select id from events where slug='kai-live');
  d date := '2027-01-06';
  actor uuid := gen_random_uuid();
  bot uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  job uuid;
  claim jsonb;
begin
  assert not has_function_privilege('anon',fn,'execute');
  assert not has_function_privilege('authenticated',fn,'execute');
  assert has_function_privilege('service_role',fn,'execute');
  insert into auth.users values (actor);
  insert into team_members(id,email,display_name,role) values(actor,'admin@example.invalid','Desk','admin');
  update live_sessions set zoom_starts_at=now()-interval '1 minute',zoom_ends_at=now()+interval '1 hour',
    kaitlyn_bot_id=bot where event_id=e and session_date=d;
  insert into registrants(id,event_id,session_date,token,first_name,email,phone,sms_consent) values
    (a,e,d,'kai-a','A','a@example.invalid','4035550101',true),
    (b,e,d,'kai-b','B','b@example.invalid','4035550102',true);
  -- Exercise the actual 068 webhook matcher, including connection ordering.
  assert record_live_attendance('81730470332','1799280000000','kai-device','join',now(),1,null,'a@example.invalid')=1;
  assert exists(select from live_attendance_events where event_id=e and session_date=d and registrant_id=a);
  assert claim_live_send(e,d,actor,'booking','zoom',array[a]) is null;
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,true,gen_random_uuid()) is null;
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[b],false,1,true,bot) is null;
  assert kai_claim_live_send(e,d,actor,'rejoin','zoom',array[a],false,1,false,bot) is null;
  assert kai_claim_live_send(e,d,actor,'remove','bot','{}',false,0,false,bot) is not null;
  update registrants set source='test' where id=a;
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,false,bot) is null;
  update registrants set source='site',blocked_at=now() where id=a;
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,false,bot) is null;
  update registrants set blocked_at=null,sms_consent=false where id=a;
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,false,bot) is null;
  update registrants set sms_consent=true where id=a;
  insert into sms_opt_outs(phone_e164,source) values ('+14035550101','manual');
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,false,bot) is null;
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,true,bot) is null;
  delete from sms_opt_outs where phone_e164='+14035550101';
  claim := kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,true,bot);
  assert claim->>'post_chat'='true' and claim->'ids'='[]'::jsonb;
  assert not exists(select from live_control_results where press_id=(claim->>'id')::uuid);
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,true,bot) is null;
  claim := kai_claim_live_send(e,d,actor,'booking','zoom',array[a,b],false,2,false,bot);
  assert claim->>'post_chat'='false' and claim->'ids'=jsonb_build_array(a);
  job := (claim->>'id')::uuid;
  assert live_send_allowed(job,a,'+14035550101');
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[a],false,1,false,bot) is null;
  insert into sms_opt_outs(phone_e164,source) values ('+14035550101','manual');
  assert not live_send_allowed(job,a,'+14035550101');
  claim := kai_claim_live_send(e,d,actor,'rejoin','zoom',array[b],false,1,false,bot);
  assert claim->'ids'=jsonb_build_array(b) and claim->>'post_chat'='false';
  assert kai_claim_live_send(e,d,actor,'rejoin','zoom',array[b],false,1,false,bot) is null;
  assert record_live_attendance('81730470332','1799280000000','kai-late','join',now(),2,null,'b@example.invalid')=1;
  assert not live_send_allowed((claim->>'id')::uuid,b,'+14035550102');
  assert kai_claim_live_send(e,d,actor,'booking','zoom',array[b],false,1,false,bot)->'ids'=jsonb_build_array(b);
end $$;
rollback;
