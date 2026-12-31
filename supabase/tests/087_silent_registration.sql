begin;
insert into events(slug,title,end_url) values ('kai-r','Encore','') on conflict do nothing;
do $$
declare
  person jsonb := '{"email":"silent@example.invalid","first_name":"Test","email_hash":"fixture"}';
  eid uuid := (select id from events where slug='ailg-r');
  held uuid;
  today date := '2033-03-14';
begin
  assert not has_function_privilege('anon','recording_seat(text,jsonb,date,text)','execute');
  perform recording_seat('ailg-r',person,today);
  perform recording_seat('ailg-r',person,today+1);
  perform recording_seat('kai-r',person,today);
  assert (select count(*) from registrants where silent)=2;
  select id into strict held from registrants where silent and event_id=eid;
  assert not exists(select from registrant_outcomes where registrant_id=held);
  assert not exists(select from session_metrics where session_date='-infinity');
  assert not exists(select from registrants where silent and (zoom_retry_at is not null or confirmation_sent_at is not null));
  begin
    perform recording_seat('ailg-l',person,today);
    raise exception 'Live event accepted';
  exception when no_data_found then null;
  end;
  assert recording_seat('ailg-r',person,today,'aaaaabbbbbcc')='aaaaabbbbbcc';
  assert recording_seat('ailg-r',person,today,'zzzzzbbbbbcc')='aaaaabbbbbcc';
  perform recording_seat('ailg-r',person,today);
  assert not exists(select from registrants where silent and event_id=eid);
  assert exists(select from registrant_outcomes where registrant_id=held and session_date=today);
  assert (select registered from session_metrics where event_id=eid and session_date=today)=1;
  perform recording_seat('ailg-r',person,today+1);
  insert into registrants(event_id,email,first_name,token,session_date)
    values(eid,person->>'email','Test','dddddbbbbbcc',today+1);
  assert recording_seat('ailg-r',person,today+1,'aaaazbbbbbcc')='dddddbbbbbcc';
  assert not exists(select from registrants where silent and event_id=eid);
end $$;
rollback;
