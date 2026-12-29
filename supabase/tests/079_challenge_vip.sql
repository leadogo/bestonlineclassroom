begin;
do $$
declare
  rid uuid := gen_random_uuid(); seat record; receipt jsonb; first_token text; bot uuid := gen_random_uuid();
begin
  assert not has_table_privilege('anon','challenge_vip','select');
  assert not has_table_privilege('authenticated','challenge_vip','select');
  assert not has_function_privilege('authenticated','record_challenge_vip(text,jsonb,boolean)','execute');
  assert not has_function_privilege('anon','vip_claim_kaitlyn_message(uuid,text,bigint)','execute');
  assert (select day2_end='2027-01-13 02:00Z' from challenge_pair('2027-01-11'));
  assert (select day2_end='2027-03-24 01:00Z' from challenge_pair('2027-03-22'));
  update live_sessions set starts_at=now()+interval '1 day', ends_at=now()+interval '2 days'
    where event_id=(select id from events where slug='challenge');
  update live_sessions set starts_at=now()+interval '3 days', ends_at=now()+interval '4 days'
    where extract(isodow from session_date)=2 and event_id=(select id from events where slug='challenge');
  perform challenge_register_live(jsonb_build_object('site_registration_id',rid,'token','vipabcdefghj','day2_token','vipabcdefghi',
    'first_name','Fixture','source','test','email','vip@example.invalid','email_hash','test','sms_consent',false,'attribution','{}'::jsonb));
  select * into strict seat from challenge_vip_seat(rid,'2027-01-11');
  assert not seat.purchased;
  assert seat.day2_start < seat.starts_at;
  assert not exists(select from challenge_vip_seat(rid,'2027-01-25'));
  receipt := to_jsonb(seat) || jsonb_build_object('rid',rid,'seat_date','2027-01-11','meeting_id','123456789',
    'occurrence_id','123','cents',2997,'email','ana@example.invalid','buyer','Ana');
  assert not record_challenge_vip('pay_kit',null,false);
  assert not record_challenge_vip('pay_bare',null,false);
  assert record_challenge_vip('pay_bare',receipt,false);
  assert (select refunded_at is not null from challenge_vip where payment_id='pay_bare');
  assert record_challenge_vip('pay_early',null,true);
  assert record_challenge_vip('pay_early',receipt,false);
  assert (select refunded_at is not null and challenge_vip.rid is null from challenge_vip where payment_id='pay_early');
  assert record_challenge_vip('pay_vip',receipt - 'occurrence_id',false);
  assert not exists(select from challenge_vip_rooms);
  update challenge_vip set occurrence_id='123' where payment_id='pay_vip';
  select token into first_token from challenge_vip where payment_id='pay_vip';
  assert first_token ~ '^[a-f0-9]{64}$';
  assert record_challenge_vip('pay_vip',receipt || '{"buyer":"Other"}',false);
  assert (select token=first_token and buyer='Ana' from challenge_vip where payment_id='pay_vip');
  assert (select purchased from challenge_vip_seat(rid,'2027-01-11'));
  -- Two other payment IDs race for one seat or one email. Neither can
  -- inherit the first buyer's links, block a future seat or cancel that buyer.
  assert record_challenge_vip('pay_same_seat',receipt || '{"email":"another@example.invalid"}',false);
  assert record_challenge_vip('pay_same_email',receipt || jsonb_build_object('day2_id',(select id from registrants where token='vipabcdefghj'),
    'email','ANA@EXAMPLE.INVALID'),false);
  assert record_challenge_vip('pay_bad_proof','{"needs_refund":"invalid_proof"}',false);
  assert record_challenge_vip('pay_bad_proof',receipt,false);
  assert (select count(*)=3 from challenge_vip where needs_refund is not null and token is null
    and occurrence_id is null and day2_id is null and zoom_url is null);
  assert (select count(*)=2 from challenge_vip where needs_refund='duplicate');
  assert (select needs_refund='invalid_proof' from challenge_vip where payment_id='pay_bad_proof');
  assert (select count(*)=1 from challenge_vip_rooms);
  assert record_challenge_vip('pay_same_seat',null,false);
  assert record_challenge_vip('pay_same_email',null,false);
  assert record_challenge_vip('pay_bad_proof',null,false);
  assert (select refunded_at is null and token=first_token from challenge_vip where payment_id='pay_vip');
  assert (select alert_claimed_at is null from challenge_vip_rooms);
  update challenge_vip_rooms set kaitlyn_bot_id=bot,starts_at=now();
  assert vip_claim_kaitlyn_message(bot,'first',1)='challenge-vip';
  assert vip_reserve_kaitlyn_reply(bot,'first');
  assert claim_kaitlyn_message(bot,'second',1) is null;
  assert record_challenge_vip('pay_vip',null,false);
  assert vip_claim_kaitlyn_message(bot,'third',2) is null;
  assert not (select purchased from challenge_vip_seat(rid,'2027-01-11'));
  assert record_challenge_vip('pay_vip',receipt,false);
  assert not exists(select from challenge_vip where refunded_at is null);
end $$;
rollback;
