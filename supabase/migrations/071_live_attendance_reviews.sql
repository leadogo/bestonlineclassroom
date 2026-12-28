set local lock_timeout = '3s';

-- A private snapshot per session. The report contains seat IDs, merged visits
-- and counts. No Zoom payload or contact details. Nothing here releases tags.
create table live_attendance_reviews (
  event_id uuid not null,
  session_date date not null,
  primary key (event_id, session_date),
  foreign key (event_id, session_date) references live_sessions(event_id, session_date) on update cascade,
  attempts integer not null check (attempts between 1 and 7),
  next_attempt_at timestamptz not null,
  review jsonb,
  notified_at timestamptz
);
alter table live_attendance_reviews enable row level security;
revoke all on live_attendance_reviews from public, anon, authenticated;
grant select,insert,update on live_attendance_reviews to service_role;

-- One night per invocation. Reserve the next try before calling Zoom. A
-- duplicate cron invocation loses the conditional upsert and gets no work.
create function claim_live_attendance_review()
returns table (event_id uuid, session_date date, slug text, webinar text, occurrence text,
               attempt integer, lease timestamptz, review jsonb, feed_seen boolean)
language sql security invoker set search_path = public, pg_temp as $$
  with due as (
    select s.event_id, s.session_date, e.slug, e.zoom_webinar_id, s.zoom_occurrence_id,
           r.attempts, r.review
      from live_sessions s join events e on e.id=s.event_id
      left join live_attendance_reviews r using (event_id, session_date)
     where e.join_mode='zoom' and s.status <> 'Vacation'
       and coalesce(s.zoom_ends_at,s.ends_at) between now()-interval '1 day' and now()-interval '30 minutes'
       and r.notified_at is null and (r.next_attempt_at is null or r.next_attempt_at <= now())
       and exists (select from registrants a where a.event_id=s.event_id and a.session_date=s.session_date
                   and a.source <> 'test' and a.blocked_at is null)
     order by coalesce(s.zoom_ends_at,s.ends_at), s.event_id limit 1
  ), claimed as (
    insert into live_attendance_reviews as r(event_id, session_date, attempts, next_attempt_at)
      select d.event_id, d.session_date, 1, date_trunc('minute',now()) + interval '1 hour' from due d
    on conflict (event_id,session_date) do update
      set attempts = case when r.review is null then least(7,r.attempts+1) else r.attempts end,
          next_attempt_at = date_trunc('minute',now()) +
            case when r.review is null and r.attempts < 7 then interval '1 hour' else interval '5 minutes' end
      where r.notified_at is null and r.next_attempt_at <= now()
    returning *
  )
  select c.event_id, c.session_date, d.slug, d.zoom_webinar_id, d.zoom_occurrence_id,
         case when d.attempts=7 then null else c.attempts end, c.next_attempt_at, c.review,
         exists(select from live_attendance_events a where a.event_id=c.event_id and a.session_date=c.session_date)
    from claimed c join due d using(event_id, session_date);
$$;
revoke all on function claim_live_attendance_review() from public, anon, authenticated;
grant execute on function claim_live_attendance_review() to service_role;
