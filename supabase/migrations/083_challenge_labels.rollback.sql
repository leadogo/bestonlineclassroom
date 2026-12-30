-- Preserve unrelated tags, subsequent edits and labels owned by directory sync.
set local lock_timeout = '3s';

do $$
declare
  challenge_id uuid;
begin
  update public.events set tags=tags - 'registered'
    where slug='challenge' and join_mode='zoom' and tags->>'registered'='challenge_registered'
      and exists (select from public._migrations where name='083_challenge_labels.sql')
    returning id into challenge_id;
  if not found then
    raise exception 'Reconcile the Challenge registered mapping before rolling back 083';
  end if;

  update public.live_sessions set session=null
    where event_id=challenge_id and directory is null and session_date between '2027-01-01' and '2027-12-31'
      and ((extract(isodow from session_date)=1 and session='d1')
        or (extract(isodow from session_date)=2 and session='d2'));

  delete from public._migrations where name='083_challenge_labels.sql';
end $$;
