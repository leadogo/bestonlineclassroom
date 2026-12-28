-- Isolated weekly fixture. Move the starts relative to transaction-stable now().
begin;
do $$
declare
  e uuid;
  signup jsonb;
  original record;
  seat record;
  alias_id uuid := gen_random_uuid();
  rid uuid;
begin
  select id into strict e from events where slug = 'ailg-l';
  delete from live_sessions where event_id = e;
  insert into live_sessions(event_id, session_date, zoom_occurrence_id, starts_at, ends_at) values
    (e, '2027-01-05', 'tonight', now() + interval '1 minute', now() + interval '2 hours 1 minute'),
    (e, '2027-01-12', 'next', now() + interval '7 days', now() + interval '7 days 2 hours');
  signup := jsonb_build_object('site_registration_id', gen_random_uuid(), 'token', 'abcdefghjkmn',
    'first_name', 'Fixture', 'source', 'test', 'email', 'fixture@example.invalid', 'email_hash', 'test',
    'sms_consent', false, 'consent_version', 'v1', 'consent_text', 'No', 'attribution', '{}'::jsonb);

  -- 6:59 PM ET. Keep both IDs for retries while the session is running.
  select * into strict original from register_live(signup);
  assert original.created and original.seat_date = '2027-01-05';
  select * into strict seat from register_live(signup || jsonb_build_object('site_registration_id', alias_id, 'token', 'abcdefghjkm2'));
  assert seat.seat_id = original.seat_id;

  -- 7:00 PM ET exactly.
  update live_sessions set starts_at = now() where event_id = e and zoom_occurrence_id = 'tonight';
  select * into strict seat from register_live(signup || jsonb_build_object(
    'site_registration_id', gen_random_uuid(), 'email', 'other@example.invalid', 'token', 'abcdefghjkm3'));
  assert seat.created and seat.seat_date = '2027-01-12';

  -- 7:10 PM ET. Same email, fresh submission gets next week.
  update live_sessions set starts_at = now() - interval '10 minutes' where event_id = e and zoom_occurrence_id = 'tonight';
  select * into strict seat from register_live(signup || jsonb_build_object('site_registration_id', gen_random_uuid(), 'token', 'abcdefghjkm4'));
  assert seat.created and seat.seat_date = '2027-01-12' and seat.seat_id <> original.seat_id;
  foreach rid in array array[alias_id, (signup->>'site_registration_id')::uuid] loop
    select * into strict seat from register_live(signup || jsonb_build_object('site_registration_id', rid, 'token', 'abcdefghjkm5'));
    assert not seat.created and seat.seat_id = original.seat_id and seat.seat_token = original.seat_token;
  end loop;

  update live_sessions set starts_at = now() where event_id = e and zoom_occurrence_id = 'next';
  assert not exists (select 1 from register_live(signup - 'site_registration_id'));
end $$;
rollback;
