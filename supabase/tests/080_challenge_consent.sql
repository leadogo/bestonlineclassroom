-- Exercise the real upserts, including both Challenge seats and repeat site IDs.
begin;
do $$
declare
  rpc text;
  signup jsonb;
  repeat_signup jsonb;
  original record;
  saved record;
  seats uuid[];
begin
  update live_sessions set starts_at=now()-interval '2 days', ends_at=now()-interval '1 day';
  update live_sessions set starts_at=now()+interval '1 day', ends_at=now()+interval '26 hours'
    where session_date in ('2027-01-05','2027-01-06','2027-01-11');
  update live_sessions set starts_at=now()+interval '2 days', ends_at=now()+interval '50 hours'
    where session_date='2027-01-12';

  foreach rpc in array array['challenge_register_live','register_live','kai_register_live'] loop
    signup := jsonb_build_object('site_registration_id',gen_random_uuid(),'token','abcdefghjkm2','day2_token','abcdefghjkm3',
      'first_name','Fixture','source','test','email','repeat@example.invalid','email_hash','test','attribution','{}'::jsonb,
      'phone','+12025550101','sms_consent',true,'consent_version','phone-v1','consent_text','Yes',
      'consent_at','2027-01-01T00:00:00Z','consent_received_at','2027-01-01T00:00:01Z',
      'consent_ip','192.0.2.1','consent_user_agent','Fixture/1','consent_page_url','https://example.invalid/phone');
    execute format('select * from %I($1)',rpc) into strict original using signup;
    assert original.created;
    seats := array[original.seat_id];
    if rpc='challenge_register_live' then
      assert original.day2_created;
      seats := seats || original.day2_id;
    end if;

    repeat_signup := signup || jsonb_build_object('site_registration_id',gen_random_uuid(),'phone',null,
      'sms_consent',false,'consent_version','email-v1','consent_text','Email only',
      'consent_at','2027-01-02T00:00:00Z','consent_received_at','2027-01-02T00:00:01Z',
      'consent_ip','192.0.2.2','consent_user_agent','Fixture/2','consent_page_url','https://example.invalid/email');
    execute format('select * from %I($1)',rpc) into strict saved using repeat_signup;
    assert not saved.created and saved.seat_id=original.seat_id;
    assert (select count(*)=cardinality(seats) from registrants where id=any(seats)
      and phone='+12025550101' and sms_consent and consent_version='phone-v1' and consent_text='Yes'
      and consent_at='2027-01-01T00:00:00Z' and consent_received_at='2027-01-01T00:00:01Z'
      and consent_ip='192.0.2.1' and consent_user_agent='Fixture/1' and consent_page_url='https://example.invalid/phone'),
      rpc || ' lost the original phone consent on email-only signup';

    -- Step two uses the new alias. An explicit no with a phone must still replace the prior decision.
    execute format('select * from %I($1)',rpc) into strict saved using repeat_signup ||
      jsonb_build_object('phone','+12025550102','consent_version','phone-v2','consent_text','No',
        'consent_page_url','https://example.invalid/phone');
    assert not saved.created and saved.seat_id=original.seat_id;
    assert (select count(*)=cardinality(seats) from registrants where id=any(seats)
      and phone='+12025550102' and not sms_consent and consent_version='phone-v2' and consent_text='No'
      and consent_at='2027-01-02T00:00:00Z' and consent_received_at='2027-01-02T00:00:01Z'
      and consent_ip='192.0.2.2' and consent_user_agent='Fixture/2' and consent_page_url='https://example.invalid/phone'),
      rpc || ' did not replace consent with the new phone';
    execute format('select * from %I($1)',rpc) into strict saved using signup ||
      jsonb_build_object('site_registration_id',gen_random_uuid(),'consent_at','2027-01-03T00:00:00Z',
        'consent_received_at','2027-01-03T00:00:01Z');
    assert (select count(*)=cardinality(seats) from registrants where id=any(seats)
      and phone='+12025550101' and sms_consent and consent_version='phone-v1' and consent_at='2027-01-03T00:00:00Z'),
      rpc || ' did not accept renewed consent with a phone';
    delete from registrants where id=any(seats);
  end loop;
end $$;
rollback;
