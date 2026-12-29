-- Restore 079's Day 2 end for future lookups. Existing Zoom registrations stay pinned.
set local lock_timeout = '3s';

drop trigger challenge_day2_window on live_sessions;
drop function challenge_day2_window();

-- Restore the advertised two hours. A sync after the Zoom change may
-- already have observed 90 minutes. Preserve that actual Zoom window.
update live_sessions s set
  ends_at=case when s.ends_at=s.starts_at+interval '90 minutes' then s.starts_at+interval '120 minutes' else s.ends_at end,
  zoom_ends_at=case when s.zoom_starts_at=s.starts_at and s.zoom_ends_at=s.starts_at+interval '90 minutes'
    and (s.directory->>'zoom_ends_at')::timestamptz=s.starts_at+interval '120 minutes'
    then s.starts_at+interval '120 minutes' else s.zoom_ends_at end
  from events e where s.event_id=e.id and e.slug='challenge'
    and (s.session='d2' or (s.session is null and extract(isodow from s.session_date)=2));

create or replace function challenge_vip_seat(p_rid uuid, p_date date)
returns table(day2_id uuid, event_id uuid, day2 date, day2_start timestamptz, starts_at timestamptz, purchased boolean)
language sql security invoker set search_path=public,pg_temp as $$
  select b.id,p.event_id,b.session_date,p.day2_start,p.day2_end,
    exists(select from challenge_vip v where v.day2_id=b.id and v.refunded_at is null)
  from challenge_pair(p_date) p
  join registrants a on a.event_id=p.event_id and a.session_date=p.seat_date
  join registrants b on b.event_id=a.event_id and b.email=a.email and b.session_date=a.session_date+1
  where a.blocked_at is null and b.blocked_at is null and
    (a.site_registration_id=p_rid or exists(select from live_registration_aliases l
      where l.site_registration_id=p_rid and l.registrant_id=a.id))
$$;

delete from public._migrations where name='081_challenge_vip_time.sql';
