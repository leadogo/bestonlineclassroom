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
  assert (select count(*) from live_sessions) = 114;
  assert (select count(*) from live_sessions where starts_at at time zone 'America/New_York' <> session_date + time '19:00' or ends_at - starts_at <> interval '120 minutes') = 0;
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
  assert (select not sms_consent from registrants where id=r);
  assert not exists (select 1 from live_registration_aliases);
  select * into strict seat from register_live(registration || jsonb_build_object('site_registration_id', alias_id));
  assert not seat.created and seat.seat_id=r;
  assert (select count(*)=1 from live_registration_aliases where registrant_id=r);
  foreach rid in array array[alias_id, (registration->>'site_registration_id')::uuid] loop
    begin
      perform register_live(registration || jsonb_build_object('site_registration_id', rid, 'email', 'other@example.invalid', 'token', 'abcdefghjkm3'));
      raise exception 'Reused registration ID should be rejected';
    exception when sqlstate 'PT409' then null;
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
end $$;
rollback;
