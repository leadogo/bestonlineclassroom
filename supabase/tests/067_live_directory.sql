begin;
do $$
declare
  a uuid;
  k uuid;
  seat record;
  signup jsonb;
  source jsonb;
  settings jsonb;
  moved jsonb;
  original date;
  occ text;
  target date;
  actual timestamptz;
  y integer := greatest(2027,extract(year from now())::int+1);
begin
  assert not has_function_privilege('anon','sync_live_directory(jsonb,jsonb)','execute');
  assert not has_function_privilege('authenticated','sync_live_directory(jsonb,jsonb)','execute');
  assert has_function_privilege('service_role','sync_live_directory(jsonb,jsonb)','execute');
  assert not has_table_privilege('authenticated','live_directory_alerts','select');
  select id into strict a from events where slug='ailg-l';
  select id into strict k from events where slug='kai-live';
  select jsonb_agg(jsonb_build_object('slug',slug,'pitch_offset_min',65)) into settings
    from events where slug in ('ailg-l','kai-live','challenge');
  -- Keep March 17 → 18 in the future even after the original event year.
  target := make_date(y,3,18);
  original := target-1;
  update live_sessions set session_date=original, starts_at=now()+interval '3 days', ends_at=now()+interval '4 days'
    where event_id=k and session_date='2027-03-18';
  update live_sessions set session_date=make_date(y,3,10) where event_id=k and session_date='2027-03-10';
  select zoom_occurrence_id into strict occ from live_sessions where event_id=k and session_date=original;
  actual := (original + time '19:00') at time zone 'America/New_York';
  source := jsonb_build_object('slug','kai-live','zoom_webinar_id','81730470332','zoom_occurrence_id',occ,
    'date',target,'start_et','19:00','status','Moved','zoom_starts_at',actual,'zoom_ends_at',actual+interval '2h',
    'zoom_check','Zoom says Mar 17','booking_url','https://app.iclosed.io/e/fixture');
  assert sync_live_directory(settings,jsonb_build_array(source))=1;
  assert sync_live_directory(settings,jsonb_build_array(source))=1;
  assert (select status='Moved' and starts_at=actual+interval '1 day' and zoom_starts_at=actual
    and zoom_check='Zoom says Mar 17' from live_sessions where event_id=k and session_date=target);
  assert (select count(*)=114 from live_sessions);
  assert (select pitch_at_seconds=3900 from events where id=k);
  assert (select directory is null and pitch_at_seconds is null from events where slug='ailg-r');
  -- Conflict after a valid edit rolls the whole call back.
  begin
    perform sync_live_directory(settings,jsonb_build_array(source || '{"status":"Vacation"}',
      source || jsonb_build_object('date',make_date(y,3,10))));
    raise exception 'collision accepted';
  exception when unique_violation then null;
  end;
  assert (select status='Moved' from live_sessions where event_id=k and session_date=target);
  perform sync_live_directory(settings,jsonb_build_array(source ||
    jsonb_build_object('zoom_occurrence_id','999','zoom_starts_at',actual+interval '1 day',
      'zoom_ends_at',actual+interval '26 hours','zoom_check','OK')));
  assert (select zoom_occurrence_id='999' from live_sessions where event_id=k and session_date=target);
  update live_sessions set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where event_id=a;
  update live_sessions set starts_at=now()+interval '1 minute', ends_at=now()+interval '2 hours',
    session_date=make_date(y,1,extract(day from session_date)::int),
    status=case when session_date='2027-01-05' then 'Vacation' else 'On' end
    where event_id=a and session_date in ('2027-01-05','2027-01-19');
  signup := jsonb_build_object('site_registration_id',gen_random_uuid(),'token','abcdefghjkmn',
    'first_name','Fixture','source','test','email','test@example.invalid','email_hash','test','attribution','{}'::jsonb);
  select * into strict seat from register_live(signup);
  assert seat.seat_date=make_date(y,1,19);
  update registrants set zoom_join_url='https://zoom.us/w/mock',zoom_registrant_id='mock' where id=seat.seat_id;
  moved := source || '{"slug":"ailg-l","zoom_webinar_id":"86531146094","zoom_occurrence_id":"1800403200000"}' || jsonb_build_object('date',target+2);
  perform sync_live_directory(settings,jsonb_build_array(moved));
  assert (select seat_date=target+2 and seat_token='abcdefghjkmn' from register_live(signup));
  assert (select destination='https://zoom.us/w/mock' and starts_at=actual from live_link('abcdefghjkmn',true));
  assert (select starts_at=actual+interval '3 days' and destination is null from live_link('abcdefghjkmn'));
  begin
    perform sync_live_directory(settings,jsonb_build_array(moved || jsonb_build_object(
      'zoom_occurrence_id','888','zoom_starts_at',actual+interval '3 days','zoom_ends_at',actual+interval '74 hours')));
    raise exception 'Replacement accepted for occupied occurrence';
  exception when raise_exception then
    assert sqlerrm like 'Reconcile existing Zoom seats%';
  end;
  perform sync_live_directory(settings,jsonb_build_array(moved || '{"status":"Vacation"}'));
  assert not exists(select from live_link('abcdefghjkmn',true));
  assert not exists(select from register_live(signup - 'site_registration_id'));
  insert into registrants(event_id,session_date,token,first_name,email,source)
    values(a,'2027-02-02','abcdefghjkm2','Old','old@example.invalid','test');
  update live_sessions set zoom_starts_at=now(),zoom_ends_at=now()+interval '2 hours'
    where event_id=a and session_date=target+2;
  assert not exists(select from reseat_live_link('abcdefghjkm2','qrstuvwxyz23'));
  assert not exists(select from registrants where token='qrstuvwxyz23');
end $$;
rollback;
