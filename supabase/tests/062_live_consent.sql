-- Isolated fixtures only. Exercise the real seat upsert, including a repeat by alias.
begin;
do $$
declare
  e uuid;
  seat record;
  original_id uuid;
  original_token text;
  signup jsonb;
begin
  assert not has_function_privilege('anon','register_live(jsonb)','execute');
  assert not has_function_privilege('authenticated','allow_live_recovery(text,text)','execute');
  assert has_function_privilege('service_role','register_live(jsonb)','execute');
  assert has_function_privilege('service_role','allow_live_recovery(text,text)','execute');

  assert not allow_live_recovery(null, null);
  assert allow_live_recovery('network', null);
  assert (select count(*)=1 from live_link_limits);
  assert (select attempts=1 from live_link_limits where bucket='ip:network');
  for i in 1..3 loop
    assert allow_live_recovery(null, 'address');
  end loop;
  assert not allow_live_recovery(null, 'address');
  assert (select attempts=1 from live_link_limits where bucket='ip:network');

  select id into strict e from events where slug='ailg-l';
  insert into live_sessions(event_id,session_date,zoom_occurrence_id,starts_at,ends_at)
    values(e,'2099-01-05','fixture',now()+interval '1 minute',now()+interval '2 hours');
  signup := jsonb_build_object('token','abcdefghjkmn','site_registration_id',gen_random_uuid(),
    'first_name','Fixture','source','test','email','fixture@example.invalid','email_hash','test',
    'attribution','{}'::jsonb,'sms_consent',true,'consent_version','live-v4','consent_text','Yes',
    'consent_at','2027-01-01T00:00:00.000Z','consent_ip','192.0.2.1',
    'consent_user_agent','Fixture/1','consent_page_url','https://example.invalid/live-training');
  select * into strict seat from register_live(signup);
  original_id := seat.seat_id;
  original_token := seat.seat_token;
  assert seat.created;
  assert (select sms_consent and consent_at='2027-01-01T00:00:00Z'::timestamptz
    and consent_ip='192.0.2.1'::inet and consent_user_agent='Fixture/1'
    and consent_page_url='https://example.invalid/live-training' from registrants where id=original_id);

  signup := signup || jsonb_build_object('site_registration_id',gen_random_uuid(),'token','abcdefghjkm2',
    'sms_consent',false,'consent_text','No','consent_at','2027-01-02T00:00:00Z',
    'consent_ip','2001:db8::1','consent_user_agent','Fixture/2','consent_page_url','https://example.invalid/updated');
  select * into strict seat from register_live(signup);
  assert not seat.created and seat.seat_id=original_id and seat.seat_token=original_token;
  assert (select not sms_consent and consent_text='No' and consent_at='2027-01-02T00:00:00Z'::timestamptz
    and consent_ip='2001:db8::1'::inet and consent_user_agent='Fixture/2'
    and consent_page_url='https://example.invalid/updated' from registrants where id=original_id);

  perform register_live(signup - array['consent_at','consent_ip','consent_user_agent','consent_page_url']);
  assert (select consent_at is null and consent_ip is null and consent_user_agent is null
    and consent_page_url is null from registrants where id=original_id);
end $$;
rollback;
