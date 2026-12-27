-- Run on an isolated database after migration 059. All fixtures roll back.
begin;
do $$
declare
  r uuid;
  n int;
  job record;
  registration jsonb;
  seat record;
  alias_id uuid := gen_random_uuid();
  rid uuid;
begin
  assert not exists (select 1 from events where join_mode='zoom');
  assert not exists (select 1 from live_sessions);
  insert into events (slug, title, end_url, join_mode, zoom_webinar_id)
    values ('ailg-l', 'Fixture', '', 'zoom', '123');
  assert (select relrowsecurity from pg_class where relname='live_sessions');
  assert not has_table_privilege('anon','live_sessions','select');
  assert not has_function_privilege('authenticated','claim_live_zoom(uuid)','execute');
  assert not has_function_privilege('anon','reserve_zoom_post(uuid,timestamptz)','execute');
  assert has_function_privilege('service_role','claim_live_zoom(uuid)','execute');
  assert not has_function_privilege('anon','register_live(jsonb)','execute');
  assert not has_table_privilege('authenticated','live_registration_aliases','select');
  insert into live_sessions (event_id, session_date, zoom_occurrence_id, starts_at, ends_at)
    select id, '2099-01-05', '100', now(), now() + interval '2 hours' from events where slug='ailg-l';
  select jsonb_build_object('event_id', id, 'session_date', '2099-01-05', 'token', 'abcdefghjkmn',
      'site_registration_id', gen_random_uuid(), 'first_name', 'Fixture', 'email', 'test@example.invalid', 'email_hash', 'fixture', 'source', 'test',
      'consent_text', 'Example', 'consent_version', 'v1', 'sms_consent', false, 'attribution', '{}'::jsonb)
    into registration from events where slug='ailg-l';
  select * into strict seat from register_live(registration);
  r := seat.seat_id;
  assert seat.created and not seat.ready;
  select * into strict seat from register_live(registration || '{"token":"abcdefghjkm2","sms_consent":true}'::jsonb);
  assert not seat.created and seat.seat_id=r and seat.seat_token='abcdefghjkmn';
  assert (select sms_consent from registrants where id=r);
  insert into sms_opt_outs(phone_e164,source) values ('+12025550101','manual');
  select * into strict seat from register_live(registration || '{"phone":"+12025550101","sms_consent":true}'::jsonb);
  assert exists (select 1 from sms_opt_outs where phone_e164='+12025550101' and cleared_at is null);
  select * into strict seat from register_live(registration || '{"phone":" ","sms_consent":false,"consent_version":"v2","consent_text":"Declined"}'::jsonb);
  assert (select not sms_consent and consent_version='v2' and consent_text='Declined' and phone='+12025550101' from registrants where id=r);
  assert not exists (select 1 from live_registration_aliases);
  select * into strict seat from register_live(registration || jsonb_build_object('site_registration_id', alias_id));
  assert not seat.created and seat.seat_id=r;
  assert (select count(*)=1 from live_registration_aliases where registrant_id=r);
  foreach rid in array array[alias_id, (registration->>'site_registration_id')::uuid] loop
    begin
      perform register_live(registration || jsonb_build_object('site_registration_id', rid, 'email', 'other@example.invalid', 'token', 'abcdefghjkm3'));
      raise exception 'Reused registration ID should be rejected';
    exception when sqlstate 'PT422' then null;
    end;
  end loop;
  assert not has_function_privilege('authenticated','save_live_answer(text, text)','execute');
  assert not save_live_answer('abcdefghjkm3','buyers');
  assert save_live_answer('abcdefghjkmn','buyers');
  assert save_live_answer('abcdefghjkmn','follow_up');
  assert (select want='follow_up' from registrants where id=r);
  select * into strict job from claim_live_zoom(r);
  assert not job.retry;
  select count(*) into n from claim_live_zoom(null);
  assert n=0;
  assert not reserve_zoom_post(r,now());
  for i in 1..3 loop
    update registrants set zoom_retry_at=now() where id=r;
    select * into strict job from claim_live_zoom(null);
    assert job.retry=(i>1);
    assert reserve_zoom_post(job.id,job.lease);
  end loop;
  update registrants set zoom_retry_at=now() where id=r;
  select * into strict job from claim_live_zoom(null);
  assert not reserve_zoom_post(job.id,job.lease);
  assert (select cardinality(zoom_attempts)=3 and zoom_retry_at=now()+interval '24 hours' from registrants where id=r);
  update registrants set zoom_retry_at=now(), zoom_registrant_id='fake', zoom_join_url='https://example.invalid' where id=r;
  select count(*) into n from claim_live_zoom(null);
  assert n=0;
  select * into strict seat from register_live(registration);
  assert seat.ready and not seat.created;
  -- A response lost at 9 PM can be retried after the next session opens.
  update live_sessions set starts_at=now()-interval '2 hours', ends_at=now();
  insert into live_sessions (event_id, session_date, zoom_occurrence_id, starts_at, ends_at)
    select id, '2099-01-19', '101', now()+interval '14 days', now()+interval '14 days 2 hours' from events where slug='ailg-l';
  foreach rid in array array[alias_id, (registration->>'site_registration_id')::uuid] loop
    select * into strict seat from register_live(registration || jsonb_build_object('site_registration_id', rid,
      'token','abcdefghjkm4','phone','+12025550102','consent_text','New','consent_version','v3','sms_consent',true));
    assert seat.ready and not seat.created and seat.seat_id=r and seat.seat_date='2099-01-05' and seat.ends_at=now();
  end loop;
  assert (select count(*) from registrants where event_id=(registration->>'event_id')::uuid)=1;
  select * into strict seat from register_live(registration || '{"consent_version":"v4","consent_text":"No","sms_consent":false}'::jsonb);
  assert (select not sms_consent and consent_version='v4' and consent_text='No' and phone='+12025550102'
    and zoom_registrant_id='fake' and zoom_join_url='https://example.invalid' and token='abcdefghjkmn' from registrants where id=r);
  select * into strict seat from register_live(registration || jsonb_build_object('site_registration_id',gen_random_uuid(),'token','abcdefghjkm5'));
  assert seat.created and seat.seat_id<>r and seat.seat_date='2099-01-19';
end $$;
rollback;
