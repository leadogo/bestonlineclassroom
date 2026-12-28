-- Isolated fixtures only.
begin;
do $$
declare
  e uuid;
  seat uuid;
  other_seat uuid;
  signup jsonb;
begin
  select id into strict e from events where slug = 'ailg-l';
  insert into live_sessions(event_id,session_date,zoom_occurrence_id,starts_at,ends_at)
    values(e,'2099-01-05','fixture',now()+interval '1 minute',now()+interval '2 hours');
  signup := jsonb_build_object('token','abcdefghjkmn','first_name','Fixture','source','test',
    'email','fixture@example.invalid','email_hash','test','attribution','{}'::jsonb,
    'sms_consent',true,'consent_version','v1','consent_text','Yes',
    'consent_at','2027-01-01T01:00:00Z','consent_received_at','2027-01-01T01:00:02Z');
  select seat_id into strict seat from register_live(signup);
  assert (select consent_at='2027-01-01T01:00:00Z' and consent_received_at='2027-01-01T01:00:02Z'
          from registrants where id=seat);
  perform register_live(signup || jsonb_build_object('token','abcdefghjkm2','sms_consent',false,
    'consent_at',null,'consent_received_at','2027-01-01T02:00:02Z'));
  assert (select not sms_consent and consent_at is null and consent_received_at='2027-01-01T02:00:02Z'
          from registrants where id=seat);

  select seat_id into strict other_seat from register_live(signup || jsonb_build_object(
    'token','abcdefghjkm3','email','other@example.invalid','email_hash','other'));
  insert into link_clicks(path, outcome, registrant_id, src, at) values
    ('calendar','add',seat,'google',now()),
    ('calendar','add',seat,'google',now()+interval '9 minutes 59 seconds'),
    ('calendar','add',seat,'google',now()+interval '10 minutes'),
    ('calendar','add',seat,'apple',now()),
    ('calendar','add',other_seat,'google',now()),
    ('zoom','live',seat,'google',now()),
    ('zoom','live',seat,'google',now());
  assert (select array_agg(at order by at)=array[now(), now()+interval '10 minutes']
          from link_clicks where path='calendar' and registrant_id=seat and src='google');
  assert (select count(*)=1 from link_clicks where registrant_id=seat and src='apple');
  assert (select count(*)=1 from link_clicks where registrant_id=other_seat and src='google');
  assert (select count(*)=2 from link_clicks where registrant_id=seat and path='zoom');
end $$;
rollback;
