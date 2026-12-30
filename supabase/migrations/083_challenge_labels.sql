-- MAR-109. One registration covers both seats. Only outcome tags are day-specific.
set local lock_timeout = '3s';

do $$
declare
  challenge_id uuid;
begin
  update public.events set tags=tags || '{"registered":"challenge_registered"}'::jsonb
    where slug='challenge' and join_mode='zoom'
      and jsonb_typeof(tags)='object' and not (tags ? 'registered')
    returning id into challenge_id;
  if not found then
    raise exception 'Check the Challenge event and registered mapping before applying 083';
  end if;

  -- 067 sync owns rows with a directory snapshot. A manual seed label would
  -- be indistinguishable from our backfill at rollback, so never claim one.
  if exists (select from public.live_sessions where event_id=challenge_id and directory is null
      and session is not null and session_date between '2027-01-01' and '2027-12-31') then
    raise exception 'Reconcile manual Challenge labels before applying 083';
  end if;

  update public.live_sessions set session=case extract(isodow from session_date) when 1 then 'd1' else 'd2' end
    where event_id=challenge_id and session is null and directory is null
      and session_date between '2027-01-01' and '2027-12-31' and extract(isodow from session_date) in (1,2);
end $$;
