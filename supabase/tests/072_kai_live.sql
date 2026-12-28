begin;
do $$
declare
  signature text;
  signup jsonb;
  a record;
  k record;
  job record;
  alias_id uuid := gen_random_uuid();
begin
  foreach signature in array array['kai_register_live(jsonb)', 'kai_live_link(text,boolean)',
      'kai_claim_live_zoom(uuid)', 'kai_save_live_answer(text,text)', 'kai_reseat_live_link(text,text)']
  loop
    assert not has_function_privilege('anon',signature,'execute');
    assert not has_function_privilege('authenticated',signature,'execute');
    assert has_function_privilege('service_role',signature,'execute');
  end loop;

  -- Use the actual 060 occurrences regardless of the CI clock.
  update live_sessions set starts_at=now()-interval '2 days', ends_at=now()-interval '1 day';
  update live_sessions set starts_at=now()+interval '1 day', ends_at=now()+interval '26 hours'
    where session_date in ('2027-01-05','2027-01-06');
  signup := jsonb_build_object('site_registration_id',gen_random_uuid(),'token','abcdefghjkm2',
    'first_name','Fixture','source','test','email','same@example.invalid','email_hash','test','sms_consent',false,'attribution','{}'::jsonb);
  select * into strict a from register_live(signup);
  assert a.seat_date='2027-01-05' and a.short_name='AI Appointments LIVE Training';
  begin
    perform kai_register_live(signup);
    raise exception 'Cross-event registration ID accepted';
  exception when sqlstate 'PT422' then null;
  end;
  signup := signup || jsonb_build_object('site_registration_id',gen_random_uuid(),'token','abcdefghjkm3');
  select * into strict k from kai_register_live(signup);
  assert k.created and k.seat_date='2027-01-06' and k.short_name='Katherine AI Live' and k.seat_id<>a.seat_id;
  assert (select seat_id=k.seat_id and not created from kai_register_live(signup || jsonb_build_object('site_registration_id',alias_id)));
  assert (select registrant_id=k.seat_id from live_registration_aliases where site_registration_id=alias_id);
  assert not exists(select from claim_live_zoom(k.seat_id));
  assert not exists(select from kai_claim_live_zoom(a.seat_id));
  select * into strict job from claim_live_zoom(null);
  assert job.id=a.seat_id and job.webinar='86531146094' and job.occurrence='1799193600000';
  select * into strict job from kai_claim_live_zoom(null);
  assert job.id=k.seat_id and job.webinar='81730470332' and job.occurrence='1799280000000';
  assert reserve_zoom_post(job.id,job.lease);
  assert not exists(select from kai_claim_live_zoom(k.seat_id));
  assert not save_live_answer(k.seat_token,'buyers') and not kai_save_live_answer(a.seat_token,'buyers');
  assert kai_save_live_answer(k.seat_token,'listings') and save_live_answer(a.seat_token,'buyers');
  assert not exists(select from live_link(k.seat_token,true));
  assert not exists(select from kai_live_link(a.seat_token,true));
  update registrants set zoom_join_url='https://zoom.us/w/kai', zoom_registrant_id='fixture' where id=k.seat_id;
  assert (select destination is null and short_name=k.short_name from kai_live_link(k.seat_token));
  assert (select destination='https://zoom.us/w/kai' from kai_live_link(k.seat_token,true));
  update live_sessions set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where session_date=k.seat_date;
  update live_sessions set starts_at=now()+interval '5 minutes',ends_at=now()+interval '2 hours' where session_date='2027-01-13';
  assert not exists(select from reseat_live_link(k.seat_token,'abcdefghjkm4'));
  assert (select session_date='2027-01-13' from kai_reseat_live_link(k.seat_token,'abcdefghjkm4'));
  assert (select occurrence='1799884800000' from kai_claim_live_zoom(null));
end $$;
rollback;
