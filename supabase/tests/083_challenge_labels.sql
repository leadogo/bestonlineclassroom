begin;
set local time zone 'Pacific/Auckland';
do $$
declare
  challenge_id uuid;
begin
  select id into strict challenge_id from events where slug='challenge' and join_mode='zoom';
  assert exists (select from _migrations where name='083_challenge_labels.sql');
  assert (select tags='{"registered":"challenge_registered","other":"keep"}'::jsonb from events where id=challenge_id);
  assert not exists (select from events where id<>challenge_id and tags->>'registered'='challenge_registered');
  assert not exists (select from live_sessions where event_id<>challenge_id and session is not null);
  assert (select count(*)=44
      and count(*) filter (where session='d1' and extract(isodow from session_date)=1)=22
      and count(*) filter (where session='d2' and extract(isodow from session_date)=2)=22
    from live_sessions where event_id=challenge_id);
  assert not exists (select from live_sessions where event_id=challenge_id
    and ends_at-starts_at <> case session when 'd1' then interval '120 minutes' else interval '90 minutes' end);
end $$;
rollback;
