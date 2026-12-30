begin;
do $$
declare
  run_id uuid := gen_random_uuid();
  s live_sessions%rowtype;
  change jsonb;
  day jsonb := '[{"date":"2027-12-25","closed":true}]';
  seat record;
begin
  assert not has_table_privilege('anon','ailgr_off_days','select');
  assert not has_function_privilege('authenticated','funnel_snapshot()','execute');
  assert not has_function_privilege('anon','sync_live_directory(uuid,jsonb,jsonb)','execute');
  assert has_function_privilege('service_role','sync_live_directory(uuid,jsonb,jsonb)','execute');
  assert claim_funnel_sync(run_id);
  assert not claim_funnel_sync(gen_random_uuid());
  select l.* into strict s from live_sessions l join events e on e.id=l.event_id
    where e.slug='ailg-l' and l.session_date='2027-01-05';
  update live_sessions set starts_at=now()+interval '1 hour',ends_at=now()+interval '3 hours'
    where event_id=s.event_id and session_date=s.session_date;
  assert jsonb_array_length(funnel_snapshot()->'sessions')>0;
  change := jsonb_build_object('slug','ailg-l','date',s.session_date,'previous','On',
    'occurrence',s.zoom_occurrence_id,'status','Vacation');
  perform sync_live_directory(run_id,jsonb_build_array(change),day);
  assert exists(select from ailgr_off_days where date='2027-12-25');
  assert exists(select from live_sessions where event_id=s.event_id and session_date=s.session_date and status='Vacation');
  perform sync_live_directory(run_id,jsonb_build_array(change || '{"status":"On","previous":"Vacation","calendar_id":"bocaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'),
    '[{"date":"2027-12-25","closed":false}]');
  assert not exists(select from ailgr_off_days);
  assert exists(select from live_sessions where event_id=s.event_id and session_date=s.session_date and status='On'
    and zoom_occurrence_id=s.zoom_occurrence_id and calendar_event_id is not null);
  select * into strict seat from register_live(jsonb_build_object('site_registration_id',gen_random_uuid(),
    'token','abcdefghjkmn','first_name','Fixture','source','test','email','fixture@example.invalid','email_hash','fixture','attribution','{}'::jsonb));
  assert seat.seat_date=s.session_date;
  begin
    perform sync_live_directory(run_id,jsonb_build_array(change || '{"previous_id":"bocaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'),day);
    raise exception 'Occupied date closed';
  exception when sqlstate 'P5401' then null;
  end;
  assert not exists(select from ailgr_off_days);
  begin
    perform sync_live_directory(run_id,'[]',day||day||day||day||day||day);
    raise exception 'Guard missed';
  exception when raise_exception then assert sqlerrm='Too many schedule changes';
  end;
end $$;
rollback;
