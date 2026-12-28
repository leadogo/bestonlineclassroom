begin;
do $$
declare
  e uuid;
  day date := '2027-01-05';
  job record;
begin
  assert (select relrowsecurity from pg_class where oid='live_attendance_reviews'::regclass);
  assert not has_table_privilege('anon','live_attendance_reviews','select,insert,update');
  assert not has_table_privilege('authenticated','live_attendance_reviews','select,insert,update');
  assert not has_function_privilege('anon','claim_live_attendance_review()','execute');
  assert not has_function_privilege('authenticated','claim_live_attendance_review()','execute');
  assert has_function_privilege('service_role','claim_live_attendance_review()','execute');

  select id into strict e from events where slug='ailg-l';
  insert into registrants(event_id,session_date,token,first_name,source)
    values(e,day,'review-fixture','Fixture','test');
  update live_sessions set starts_at=now()-interval '3 hours',ends_at=now()-interval '30 minutes'
    where event_id=e and session_date=day;
  assert not exists(select from claim_live_attendance_review());
  update registrants set source='site' where token='review-fixture';
  update live_sessions set zoom_ends_at=now()-interval '29 minutes' where event_id=e and session_date=day;
  assert not exists(select from claim_live_attendance_review());
  update live_sessions set zoom_ends_at=null,status='Vacation' where event_id=e and session_date=day;
  assert not exists(select from claim_live_attendance_review());
  update live_sessions set status='Moved' where event_id=e and session_date=day;

  select * into strict job from claim_live_attendance_review();
  assert job.attempt=1 and job.occurrence='1799193600000' and not job.feed_seen;
  assert job.lease=date_trunc('minute',now())+interval '1 hour';
  assert not exists(select from claim_live_attendance_review());
  insert into live_attendance_events(event_id,session_date,participant_key,kind,occurred_at,event_ts)
    values(e,day,'connection','join',now(),1000);
  for n in 2..7 loop
    update live_attendance_reviews set next_attempt_at=now();
    select * into strict job from claim_live_attendance_review();
    assert job.attempt=n and job.feed_seen;
    assert not exists(select from claim_live_attendance_review());
  end loop;
  -- A failed alert can be retried, never an eighth report pull.
  update live_attendance_reviews set next_attempt_at=now();
  select * into strict job from claim_live_attendance_review();
  assert job.attempt is null and job.review is null;
  update live_attendance_reviews set next_attempt_at=now(),review='{"ready":true}',attempts=1;
  select * into strict job from claim_live_attendance_review();
  assert job.review='{"ready":true}'::jsonb;
  assert (select attempts=1 from live_attendance_reviews);
  update live_attendance_reviews set next_attempt_at=now(),notified_at=now();
  assert not exists(select from claim_live_attendance_review());
end $$;
rollback;
