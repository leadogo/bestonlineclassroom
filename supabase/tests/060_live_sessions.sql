do $$
begin
  assert (select count(*) from events where join_mode = 'zoom') = 3;
  assert (select count(*) from events where slug = 'ailg-r' and join_mode is null) = 1;
  assert (select count(*) from live_sessions) = 114;
  assert (select count(*) from live_sessions where starts_at at time zone 'America/New_York' <> session_date + time '19:00' or ends_at - starts_at <> interval '120 minutes') = 0;
  assert (select count(*) from live_sessions s join events e on s.event_id=e.id where e.slug='ailg-l')=24;
  assert exists (select 1 from live_sessions where session_date='2027-07-08' and zoom_occurrence_id='1814914800000');
end $$;
