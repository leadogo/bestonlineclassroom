begin;
do $$
declare
  e uuid;
begin
  assert not has_function_privilege('anon','live_link(text,boolean)','execute');
  assert not has_function_privilege('authenticated','allow_live_recovery(text,text)','execute');
  assert not has_table_privilege('anon','live_link_limits','select');
  assert has_function_privilege('service_role','live_link(text,boolean)','execute');
  for i in 1..3 loop
    assert allow_live_recovery('network','mail');
  end loop;
  assert not allow_live_recovery('another','mail');
  for i in 1..27 loop
    assert allow_live_recovery('network','mail' || i);
  end loop;
  assert not allow_live_recovery('network','fresh');
  update live_link_limits set expires_at = now();
  assert allow_live_recovery('network','mail');

  select id into strict e from events where slug = 'ailg-l';
  insert into live_sessions(event_id,session_date,zoom_occurrence_id,starts_at,ends_at)
    values(e, '2099-01-05', 'fixture', now(), now() + interval '2 hours');
  insert into registrants(event_id,session_date,token,first_name,source,zoom_registrant_id,zoom_join_url)
    values(e, '2099-01-05', 'abcdefghjkmn', 'Fixture', 'test', 'test', 'https://zoom.us/w/123');
  update live_sessions set recording_url = 'https://fixture.public.blob.vercel-storage.com/videos/fixture.mp4'
    where event_id=e and session_date='2099-01-05';
  begin
    update live_sessions set recording_url = 'https://zoom.us/w/123' where event_id=e and session_date='2099-01-05';
    raise exception 'Unexpected recording destination accepted';
  exception when check_violation then null;
  end;
  assert (select destination is null from live_link('abcdefghjkmn'));
  assert (select destination = 'https://zoom.us/w/123' from live_link('abcdefghjkmn',true));
  update live_sessions set starts_at=now()-interval '2 hours', ends_at=now() where event_id=e and session_date='2099-01-05';
  assert (select destination is null from live_link('abcdefghjkmn',true));
  update registrants set blocked_at=now() where token='abcdefghjkmn';
  assert not exists(select 1 from live_link('abcdefghjkmn',true));
end $$;
rollback;
