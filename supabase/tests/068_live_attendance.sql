begin;
do $$
declare
  fn text := 'record_live_attendance(text,text,text,text,timestamptz,bigint,text,text,text,text)';
  live_id uuid;
  jane uuid;
  bob uuid;
  t timestamptz := '2027-01-06 00:02:00Z'; -- Jan 5 ET
  w text := '86531146094';
begin
  assert (select relrowsecurity from pg_class where oid='live_attendance_events'::regclass);
  assert not has_table_privilege('anon','live_attendance_events','select,insert');
  assert not has_table_privilege('authenticated','live_attendance_events','select,insert');
  assert not has_function_privilege('anon',fn,'execute');
  assert not has_function_privilege('authenticated',fn,'execute');
  assert has_function_privilege('service_role',fn,'execute');
  assert has_table_privilege('service_role','live_attendance_events','select');
  assert has_table_privilege('service_role','live_attendance_events','insert');
  select id into strict live_id from events where slug='ailg-l';
  insert into registrants(event_id,session_date,token,first_name,email,phone,zoom_registrant_id,zoom_join_url)
    values(live_id,'2027-01-05','abcdefghjkmn','Jane','Jane@example.invalid','+1 (202) 555-0101','z1','https://zoom.us/w/1')
    returning id into jane;
  insert into registrants(event_id,session_date,token,first_name,email,phone)
    values(live_id,'2027-01-05','abcdefghjkm2','Bob','bob@example.invalid','2025550102') returning id into bob;
  insert into registrants(event_id,session_date,token,first_name,email,source)
    values(live_id,'2027-01-19','abcdefghjkm3','Other night','later@example.invalid','site'),
          (live_id,'2027-01-05','abcdefghjkm4','Fixture','test@example.invalid','test');

  -- Late join delivery, retry, rejoin and second connection. Receipt order is irrelevant.
  perform record_live_attendance(w,null,'a','leave',t+interval '5 min',2000,'z1',null,null,null);
  perform record_live_attendance(w,'1799193600000','a','join',t,1000,'z1',null,null,null);
  perform record_live_attendance(w,'1799193600000','a','join',t,1000,'z1',null,null,null);
  perform record_live_attendance(w,null,'a','join',t+interval '7 min',3000,'z1',null,null,null);
  perform record_live_attendance(w,null,'b','join',t,1000,'missing','jane@example.invalid',null,null);
  assert (select count(*)=4 and bool_and(received_at is not null) from live_attendance_events
    where registrant_id=jane and event_id=live_id and session_date='2027-01-05');
  assert (select array_agg(kind order by occurred_at) from live_attendance_events where participant_key='a')
    = array['join','leave','join'];
  perform record_live_attendance(w,null,'c','join',t,1000,null,'other@example.invalid','bob','+1-202-555-0102');
  assert (select registrant_id=bob from live_attendance_events where participant_key='c');
  perform record_live_attendance(w,null,'shared','join',t,1000,'z1','other@example.invalid','bob','2025550102');
  assert (select registrant_id=bob from live_attendance_events where participant_key='shared');
  perform record_live_attendance(w,null,'unknown','join',t,1000,'z1','other@example.invalid',null,null);
  assert exists(select from live_attendance_events where participant_key='unknown' and registrant_id is null);

  -- Unknown, conflicting, test, blocked, ambiguous and wrong-night seats stay unmatched.
  perform record_live_attendance(w,null,'d','join',t,1000,null,null,null,null);
  perform record_live_attendance(w,null,'e','join',t,1000,'z1','bob@example.invalid',null,null);
  perform record_live_attendance(w,null,'f','join',t,1000,null,'test@example.invalid',null,null);
  perform record_live_attendance(w,null,'g','join',t,1000,null,'later@example.invalid',null,null);
  perform record_live_attendance(w,null,'h','join',t,1000,null,null,'jane','2025550102');
  update registrants set blocked_at=now() where id=bob;
  perform record_live_attendance(w,null,'i','join',t,1000,null,'bob@example.invalid',null,null);
  update registrants set first_name='Jane',phone='2025550101',blocked_at=null where id=bob;
  perform record_live_attendance(w,null,'j','join',t,1000,null,null,'jane','2025550101');
  assert (select count(*)=8 from live_attendance_events where registrant_id is null);

  perform record_live_attendance(w,'1800403200000','wrong','join',t,1000,'z1',null,null,null);
  perform record_live_attendance(w,null,'outside','join',t+interval '1 day',1000,'z1',null,null,null);
  update events set zoom_webinar_id='1234' where slug='ailg-r';
  perform record_live_attendance('1234',null,'recorded','join',t,1000,'z1',null,null,null);
  update live_sessions set starts_at=t,ends_at=t+interval '1 hour' where event_id=live_id and session_date='2027-01-19';
  perform record_live_attendance(w,null,'ambiguous','join',t,1000,'z1',null,null,null);
  assert (select count(*)=14 from live_attendance_events);
  assert not exists(select from attendance);
end $$;

-- Run on the seed alone and when the directory migration is already present.
alter table live_sessions add column if not exists status text default 'On',
  add column if not exists zoom_starts_at timestamptz, add column if not exists zoom_ends_at timestamptz;
do $$
declare
  w text := '86531146094';
  t timestamptz := '2027-01-08 00:02:00Z';
begin
  update live_sessions set status='Vacation' where zoom_occurrence_id='1799193600000';
  perform record_live_attendance(w,'1799193600000','vacation','join','2027-01-06 00:02:00Z',1000,null,null,null,null);
  update live_sessions set status='Moved', zoom_starts_at=t, zoom_ends_at=t+interval '2 hours'
    where zoom_occurrence_id='1799193600000';
  perform record_live_attendance(w,'1799193600000','advertised','join','2027-01-06 00:02:00Z',1000,null,null,null,null);
  perform record_live_attendance(w,null,'verified','join',t,1000,null,null,null,null);
  assert not exists(select from live_attendance_events where participant_key in ('vacation','advertised'));
  assert exists(select from live_attendance_events where participant_key='verified' and session_date='2027-01-05');
end $$;
rollback;
