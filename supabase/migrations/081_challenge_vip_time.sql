-- MAR-92. Anchor VIP to the Day 2 calendar date, independent of webinar length.
-- Preserve the public sessions, purchase cutoff, existing receipts and RPC grants.
set local lock_timeout = '3s';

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
