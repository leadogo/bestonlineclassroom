-- MAR-92. Anchor VIP to the Day 2 calendar date, independent of webinar length.
-- Preserve Day 1, the purchase cutoff, existing receipts and RPC grants.
set local lock_timeout = '3s';

-- 060 has no day labels. Once 067 syncs, use its d2 label, including
-- moved dates. The sync rewrites ends_at to start + 120 minutes each run.
create function challenge_day2_window() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if exists(select from events where id=new.event_id and slug='challenge') then
    if new.ends_at=new.starts_at+interval '120 minutes' then
      new.ends_at := new.starts_at+interval '90 minutes';
    end if;
    -- Keep the raw GET in directory. Until Zoom is updated, enforce the
    -- same cutoff on matching two-hour occurrences for links and Recall.
    if new.zoom_starts_at=new.starts_at and new.zoom_ends_at=new.starts_at+interval '120 minutes' then
      new.zoom_ends_at := new.starts_at+interval '90 minutes';
    end if;
  end if;
  return new;
end $$;
revoke all on function challenge_day2_window() from public,anon,authenticated;
create trigger challenge_day2_window before insert or update of
  event_id,session_date,session,starts_at,ends_at,zoom_starts_at,zoom_ends_at on live_sessions
  for each row when (new.session='d2' or (new.session is null and extract(isodow from new.session_date)=2))
  execute function challenge_day2_window();

-- Run the same normalization for both seeded and already synced dates.
update live_sessions s set ends_at=s.ends_at from events e
  where s.event_id=e.id and e.slug='challenge'
    and (s.session='d2' or (s.session is null and extract(isodow from s.session_date)=2));

create or replace function challenge_vip_seat(p_rid uuid, p_date date)
returns table(day2_id uuid, event_id uuid, day2 date, day2_start timestamptz, starts_at timestamptz, purchased boolean)
language sql security invoker set search_path=public,pg_temp as $$
  select b.id,p.event_id,b.session_date,p.day2_start,
    (b.session_date + time '20:30') at time zone 'America/New_York',
    exists(select from challenge_vip v where v.day2_id=b.id and v.refunded_at is null)
  from challenge_pair(p_date) p
  join registrants a on a.event_id=p.event_id and a.session_date=p.seat_date
  join registrants b on b.event_id=a.event_id and b.email=a.email and b.session_date=a.session_date+1
  where a.blocked_at is null and b.blocked_at is null and
    (a.site_registration_id=p_rid or exists(select from live_registration_aliases l
      where l.site_registration_id=p_rid and l.registrant_id=a.id))
$$;
