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
  assert (select indisvalid from pg_index where indexrelid='registrant_recording_identity'::regclass);
  assert not exists(select from outcome_tags t join registrants r on r.id=t.registrant_id where r.silent);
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
  assert exists(select from outcome_tags where registrant_id=held and tag='ailgr_registered');
  update events set tags='{"registered":"kair_registered"}' where slug='kai-r';
  perform recording_seat('kai-r',person,today,'zzzzzaaaaacc');
  perform recording_seat('kai-r',person,today+1,'zzzzzaaaaadd');
  assert (select count(*) from outcome_tags where tag='kair_registered')=2;
  assert not exists(select from registrants where silent and event_id=eid);
  assert exists(select from registrant_outcomes where registrant_id=held and session_date=today);
  assert (select registered from session_metrics where event_id=eid and session_date=today)=1;
  perform recording_seat('ailg-r',person,today+1);
  insert into registrants(event_id,email,first_name,token,session_date)
    values(eid,person->>'email','Test','dddddbbbbbcc',today+1);
  assert recording_seat('ailg-r',person,today+1,'aaaazbbbbbcc')='dddddbbbbbcc';
  assert not exists(select from registrants where silent and event_id=eid);
  assert not exists(select from outcome_tags t join registrants r on r.id=t.registrant_id where r.token='dddddbbbbbcc');
end $$;
do $$
declare
  network text := repeat('a',64);
  result jsonb;
  throttled int := 0;
  alerts int := 0;
  links jsonb := '[{"code":"aB23z9xyz45","email":"silent@example.invalid","kind":"ailg-r","scope":"","first_name":"Test","phone":"","expires_at":"2099-01-01"}]';
begin
  assert not has_table_privilege('anon','invitation_links','select');
  assert not has_function_privilege('authenticated','resolve_invitation(text,text)','execute');
  assert (select code from save_invitations(links))='aB23z9xyz45';
  assert (select code from save_invitations(jsonb_set(links,'{0,code}','"Zy23z9xyz45"')))='aB23z9xyz45';
  for i in 1..100 loop
    assert resolve_invitation('aB23z9xyz45',network) ? 'invitation';
  end loop;
  assert not exists(select from invitation_attempts);
  -- The bucket test checks the 1,000 distinct addresses produce this same key.
  for i in 1..1000 loop
    result := resolve_invitation(lpad(i::text,11,'0'),network);
    assert not (result ? 'invitation');
    if result ? 'throttled' then throttled := throttled+1; end if;
  end loop;
  assert throttled=980;
  assert (select attempts from invitation_attempts where bucket='global')=20;
  assert resolve_invitation('aB23z9xyz45',network) ? 'throttled';
  assert resolve_invitation('aB23z9xyz45',repeat('b',64)) ? 'invitation';
  for i in 1..81 loop
    result := resolve_invitation('ab23z9xyz45',lpad(i::text,64,'0'));
    if (result->>'alert')::boolean then alerts := alerts+1; end if;
  end loop;
  assert alerts=1;
  assert (select attempts from invitation_attempts where bucket='global')=101;
  update invitation_attempts set minute=minute-interval '1 minute';
  assert resolve_invitation('aB23z9xyz45',network) ? 'invitation';
  update invitation_links set expires_at=now();
  assert not (resolve_invitation('aB23z9xyz45',network) ? 'invitation');
  assert (select attempts from invitation_attempts where bucket='global')=1;
end $$;
do $$
declare
  slug_name text;
  eid uuid;
  d date;
  seat record;
  link text;
  tokens text[];
  n int;
begin
  assert not has_function_privilege('anon','register_invited_live(text,text,text[])','execute');
  assert not has_function_privilege('authenticated','claim_invitation_confirmation(uuid)','execute');
  assert not has_table_privilege('anon','invitation_confirmations','select');
  foreach slug_name in array array['ailg-l','kai-live','challenge'] loop
    eid := (select e.id from events e where e.slug=slug_name);
    d := case slug_name when 'ailg-l' then '2027-01-05'::date when 'kai-live' then '2027-01-06'::date else '2027-01-11'::date end;
    link := case slug_name when 'ailg-l' then 'cX9898xyz45' when 'kai-live' then 'dX9898xyz45' else 'eX9898xyz45' end;
    tokens := array[link||'f',link||'g'];
    update live_sessions set starts_at=now()+interval '2 days'+(session_date-d)*interval '1 day',
      ends_at=now()+interval '2 days 2 hours'+(session_date-d)*interval '1 day',status='On'
      where event_id=eid and session_date between d and d+1;
    insert into invitation_links(code,kind,email,first_name,phone,scope,expires_at)
      values(link,slug_name,'live@example.invalid','Test','',d::text,now()+interval '2 days');
    update live_sessions set status='Moved' where event_id=eid and session_date=d;
    assert not exists(select from register_invited_live(link,'fixture',tokens));
    update live_sessions set status='On' where event_id=eid and session_date=d;
    if slug_name='challenge' then
      update live_sessions set status='Vacation' where event_id=eid and session_date=d+1;
      assert not exists(select from register_invited_live(link,'fixture',tokens));
      update live_sessions set status='On' where event_id=eid and session_date=d+1;
    end if;
    select count(*) into n from register_invited_live(link,'fixture',tokens) where created;
    assert n=case when slug_name='challenge' then 2 else 1 end;
    assert (select count(*) from registrants where event_id=eid and email='live@example.invalid'
      and not silent and not sms_consent and zoom_retry_at is not null)=n;
    update registrants set sms_consent=true, consent_text='Earlier form' where event_id=eid and email='live@example.invalid';
    assert not exists(select from register_invited_live(link,'fixture',tokens) where created);
    select * into strict seat from claim_invitation_confirmation(null);
    assert seat.kind=slug_name and seat.session_date=d and seat.token=tokens[1];
    assert not exists(select from claim_invitation_confirmation(null));
    update invitation_confirmations set retry_at=now() where seat_id=seat.seat_id;
    update live_sessions set status='Vacation' where event_id=eid and session_date=d;
    assert not exists(select from claim_invitation_confirmation(seat.seat_id));
    update live_sessions set status='On' where event_id=eid and session_date=d;
    assert exists(select from claim_invitation_confirmation(seat.seat_id));
    delete from invitation_confirmations where seat_id=seat.seat_id;
    assert (select count(*) from registrants where event_id=eid and email='live@example.invalid'
      and sms_consent and consent_text='Earlier form')=n;
  end loop;
end $$;
rollback;
