begin;
do $$
declare
  live uuid := (select id from events where slug='ailg-l');
  recorded uuid := (select id from events where slug='ailg-r');
  seat record;
  member uuid := gen_random_uuid();
begin
  assert not has_table_privilege('anon','live_test_phones','select');
  assert not has_table_privilege('authenticated','live_test_phones','insert');
  assert not has_function_privilege('anon','is_live_test_phone(text)','execute');
  assert has_function_privilege('service_role','is_live_test_phone(text)','execute');
  assert not has_function_privilege('authenticated','reseat_live_link(text,text)','execute');

  insert into live_test_phones values ('+12025550100');
  insert into auth.users(id) values(member);
  insert into team_members(id,email,display_name) values(member,'team@example.invalid','Fixture');
  insert into client_wall(client_id,status,emails,email_hashes,phones,free_locals)
    values ('fixture','archived',array['client@example.invalid','team@example.invalid'],array['client-hash'],
            array['2025550100','2025550101'],array['clientname']);
  assert client_wall_hit(' Client@Example.Invalid ',null,null);
  assert client_wall_hit(null,'CLIENT-HASH',null);
  assert client_wall_hit('clientname@gmail.com',null,null);
  assert client_wall_hit(null,null,'+1 (202) 555-0101');
  assert not client_wall_hit('team@example.invalid',null,'2025550101');
  assert not client_wall_hit('client@example.invalid','client-hash','(202) 555-0100');
  assert not client_wall_hit(null,null,'+12025550100');
  assert client_wall_hit('client@example.invalid',null,'+442025550100');

  -- Exercise the actual signup, calendar lookup, Zoom queue and private link.
  update live_sessions set starts_at=now()-interval '15 days', ends_at=now()-interval '14 days' where event_id=live;
  update live_sessions set starts_at=now()+interval '5 minutes', ends_at=now()+interval '2 hours'
    where event_id=live and session_date='2027-01-05';
  select * into strict seat from register_live(jsonb_build_object('token','abcdefghjkmn','email','client@example.invalid',
    'phone','+12025550101','first_name','Client','source','site','email_hash','client-hash','attribution','{}'::jsonb));
  assert (select blocked_at is null and block_reason is null from registrants where id=seat.seat_id);
  assert exists(select from claim_live_zoom(seat.seat_id));
  update registrants set zoom_registrant_id='fixture',zoom_join_url='https://zoom.us/w/fixture' where id=seat.seat_id;
  assert exists(select from live_link(seat.seat_token) where destination is null);
  assert exists(select from live_link(seat.seat_token,true) where destination='https://zoom.us/w/fixture');

  insert into registrants(event_id,session_date,token,first_name,phone)
    select id,'2027-01-05',slug || '-phone','Client','2025550101' from events where join_mode='zoom';
  assert (select count(*)=3 from registrants where token like '%-phone' and blocked_at is null);
  insert into registrants(event_id,session_date,token,first_name,email,phone) values
    (recorded,'2027-01-05','recorded-client','Client','client@example.invalid',null),
    (recorded,'2027-01-05','recorded-number','Client',null,'+12025550101'),
    (recorded,'2027-01-06','recorded-exempt','Client','client@example.invalid','1 (202) 555-0100'),
    (live,'2027-01-05','live-exempt','Client','testphone@example.invalid','+12025550100');
  assert (select count(*)=2 from registrants where token in ('recorded-client','recorded-number')
          and blocked_at is not null and block_reason='client');
  assert (select count(*)=2 from registrants where token like '%-exempt' and blocked_at is null);

  -- A later snapshot may flag and release recorded clients only. Even a
  -- previously walled live test phone must stay untouched for Main's release.
  insert into registrants(event_id,session_date,token,first_name,phone,blocked_at,block_reason) values
    (live,'2027-01-05','old-live','Existing','+12025550100',now(),'client'),
    (recorded,'2027-01-05','mod-room','Blocked','+12025550100',now(),'mod'),
    (live,'2027-01-05','mod-live','Blocked','+12025550100',now(),'mod'),
    (recorded,'2027-01-05','late-room','Later','2025550102',null,null),
    (live,'2027-01-05','late-live','Later','2025550102',null,null);
  insert into client_wall(client_id,phones) values ('late',array['2025550102']);
  assert client_wall_apply(0) = '{"error":"cap","would_flag":1,"cap":0}'::jsonb;
  assert client_wall_apply() = '{"flagged":1,"released":0}'::jsonb;
  assert (select block_reason='client' from registrants where token='late-room');
  assert (select blocked_at is null from registrants where token='late-live');
  update client_wall set released_at=now() where client_id='late';
  assert client_wall_apply() = '{"flagged":0,"released":1}'::jsonb;
  assert (select count(*)=2 from registrants where token like 'mod-%' and blocked_at is not null and block_reason='mod');
  assert (select blocked_at is not null and block_reason='client' from registrants where token='old-live');
  assert not exists(select from live_link('old-live',true));
  assert not exists(select from live_link('mod-live',true));

  -- A returning client can use an older link. A moderator block still wins.
  update live_sessions set starts_at=now()-interval '15 days', ends_at=now()-interval '14 days' where event_id=live;
  update live_sessions set starts_at=now()+interval '5 minutes', ends_at=now()+interval '2 hours'
    where event_id=live and session_date='2027-01-19';
  assert exists(select from reseat_live_link('abcdefghjkmn','qrstuvwxyz23') where session_date='2027-01-19');
  update registrants set blocked_at=now(), block_reason='mod' where token='qrstuvwxyz23';
  assert not exists(select from reseat_live_link('abcdefghjkmn','qrstuvwxyz24'));
  assert not exists(select from reseat_live_link('mod-live','qrstuvwxyz25'));
end $$;
rollback;
