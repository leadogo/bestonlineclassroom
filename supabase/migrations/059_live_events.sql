-- MAR-36. Leave recorded rows alone. A null join_mode is the original classroom.
alter table events
  add column join_mode text check (join_mode in ('room', 'zoom')),
  add column zoom_webinar_id text unique,
  add column full_title text,
  add column short_name text;

alter table registrants
  add column want text check (want in ('buyers', 'listings', 'follow_up', 'learn_ai')),
  add column consent_version text,
  add column consent_text text,
  add column sms_consent boolean,
  add column zoom_registrant_id text,
  add column zoom_join_url text,
  add column zoom_retry_at timestamptz,
  add column zoom_attempts timestamptz[],
  add constraint zoom_registration_pair check ((zoom_registrant_id is null) = (zoom_join_url is null));

create index registrants_zoom_pending on registrants (zoom_retry_at)
  where zoom_retry_at is not null and zoom_join_url is null;

-- A second form submission can carry a fresh site registration ID.
-- Keep both confirmation pages working without changing the original seat.
create table live_registration_aliases (
  site_registration_id uuid primary key,
  registrant_id uuid not null references registrants(id) on delete cascade
);
alter table live_registration_aliases enable row level security;
revoke all on live_registration_aliases from public, anon, authenticated;
grant all on live_registration_aliases to service_role;

create table live_sessions (
  event_id uuid not null references events(id),
  session_date date not null,
  zoom_occurrence_id text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  primary key (event_id, session_date),
  unique (event_id, zoom_occurrence_id)
);
alter table live_sessions enable row level security;
revoke all on live_sessions from public, anon, authenticated;
grant all on live_sessions to service_role;

-- No inherited AILG-R automation. The other funnels are schedule data only.
insert into events (slug, title, full_title, short_name, zoom_webinar_id, join_mode, timezone,
                    start_time, days, end_url, reminder_rules, tags, autopilot)
select slug, title, full_title, short_name, webinar, 'zoom', 'America/New_York',
       '19:00', '{}'::smallint[], '', '[]'::jsonb, '{}'::jsonb, 'off'
from (values
  ('ailg-l', 'AILG Live', 'LIVE: How To Get AI To Book Buyer & Seller Appointments For You', 'AI Appointments LIVE Training', '86531146094'),
  ('kai-live', 'Katherine AI Live', 'Katherine AI Live', 'Katherine AI Live', '81730470332'),
  ('challenge', '2-Day Challenge', '2-Day Challenge', '2-Day Challenge', '85742914769')
) as seed(slug, title, full_title, short_name, webinar);

-- zoom-2027.json. Occurrence IDs are opaque, even when a session has moved.
with dates(slug, day, occurrence) as (values
  ('ailg-l', '2027-01-05', '1799193600000'),
  ('ailg-l', '2027-01-19', '1800403200000'),
  ('ailg-l', '2027-02-02', '1801612800000'),
  ('ailg-l', '2027-02-16', '1802822400000'),
  ('ailg-l', '2027-03-16', '1805238000000'),
  ('ailg-l', '2027-03-30', '1806447600000'),
  ('ailg-l', '2027-04-13', '1807657200000'),
  ('ailg-l', '2027-04-27', '1808866800000'),
  ('ailg-l', '2027-05-11', '1810076400000'),
  ('ailg-l', '2027-05-25', '1811286000000'),
  ('ailg-l', '2027-06-08', '1812495600000'),
  ('ailg-l', '2027-06-22', '1813705200000'),
  ('ailg-l', '2027-07-08', '1814914800000'),
  ('ailg-l', '2027-07-20', '1816124400000'),
  ('ailg-l', '2027-08-03', '1817334000000'),
  ('ailg-l', '2027-08-17', '1818543600000'),
  ('ailg-l', '2027-08-31', '1819753200000'),
  ('ailg-l', '2027-09-14', '1820962800000'),
  ('ailg-l', '2027-09-28', '1822172400000'),
  ('ailg-l', '2027-10-12', '1823382000000'),
  ('ailg-l', '2027-10-26', '1824591600000'),
  ('ailg-l', '2027-11-09', '1825804800000'),
  ('ailg-l', '2027-11-30', '1827014400000'),
  ('ailg-l', '2027-12-14', '1828224000000'),
  ('kai-live', '2027-01-06', '1799280000000'),
  ('kai-live', '2027-01-13', '1799884800000'),
  ('kai-live', '2027-01-20', '1800489600000'),
  ('kai-live', '2027-01-27', '1801094400000'),
  ('kai-live', '2027-02-03', '1801699200000'),
  ('kai-live', '2027-02-10', '1802304000000'),
  ('kai-live', '2027-02-17', '1802908800000'),
  ('kai-live', '2027-03-03', '1804118400000'),
  ('kai-live', '2027-03-10', '1804723200000'),
  ('kai-live', '2027-03-18', '1805324400000'),
  ('kai-live', '2027-03-24', '1805929200000'),
  ('kai-live', '2027-03-31', '1806534000000'),
  ('kai-live', '2027-04-07', '1807138800000'),
  ('kai-live', '2027-04-14', '1807743600000'),
  ('kai-live', '2027-04-21', '1808348400000'),
  ('kai-live', '2027-04-28', '1808953200000'),
  ('kai-live', '2027-05-05', '1809558000000'),
  ('kai-live', '2027-05-12', '1810162800000'),
  ('kai-live', '2027-05-19', '1810767600000'),
  ('kai-live', '2027-05-26', '1811372400000'),
  ('kai-live', '2027-06-09', '1812582000000'),
  ('kai-live', '2027-06-16', '1813186800000'),
  ('kai-live', '2027-06-23', '1813791600000'),
  ('kai-live', '2027-06-30', '1814396400000'),
  ('kai-live', '2027-07-07', '1815001200000'),
  ('kai-live', '2027-07-14', '1815606000000'),
  ('kai-live', '2027-07-21', '1816210800000'),
  ('kai-live', '2027-07-28', '1816815600000'),
  ('kai-live', '2027-08-04', '1817420400000'),
  ('kai-live', '2027-08-11', '1818025200000'),
  ('kai-live', '2027-08-18', '1818630000000'),
  ('kai-live', '2027-08-25', '1819234800000'),
  ('kai-live', '2027-09-01', '1819839600000'),
  ('kai-live', '2027-09-15', '1821049200000'),
  ('kai-live', '2027-09-22', '1821654000000'),
  ('kai-live', '2027-09-29', '1822258800000'),
  ('kai-live', '2027-10-06', '1822863600000'),
  ('kai-live', '2027-10-13', '1823468400000'),
  ('kai-live', '2027-10-20', '1824073200000'),
  ('kai-live', '2027-10-27', '1824678000000'),
  ('kai-live', '2027-11-03', '1825282800000'),
  ('kai-live', '2027-11-10', '1825891200000'),
  ('kai-live', '2027-11-17', '1826496000000'),
  ('kai-live', '2027-12-01', '1827705600000'),
  ('kai-live', '2027-12-08', '1828310400000'),
  ('kai-live', '2027-12-15', '1828915200000'),
  ('challenge', '2027-01-11', '1799712000000'),
  ('challenge', '2027-01-12', '1799798400000'),
  ('challenge', '2027-01-25', '1800921600000'),
  ('challenge', '2027-01-26', '1801008000000'),
  ('challenge', '2027-02-08', '1802131200000'),
  ('challenge', '2027-02-09', '1802217600000'),
  ('challenge', '2027-02-22', '1803340800000'),
  ('challenge', '2027-02-23', '1803427200000'),
  ('challenge', '2027-03-08', '1804550400000'),
  ('challenge', '2027-03-09', '1804636800000'),
  ('challenge', '2027-03-22', '1805756400000'),
  ('challenge', '2027-03-23', '1805842800000'),
  ('challenge', '2027-04-05', '1806966000000'),
  ('challenge', '2027-04-06', '1807052400000'),
  ('challenge', '2027-04-19', '1808175600000'),
  ('challenge', '2027-04-20', '1808262000000'),
  ('challenge', '2027-05-03', '1809385200000'),
  ('challenge', '2027-05-04', '1809471600000'),
  ('challenge', '2027-05-17', '1810594800000'),
  ('challenge', '2027-05-18', '1810681200000'),
  ('challenge', '2027-06-14', '1813014000000'),
  ('challenge', '2027-06-15', '1813100400000'),
  ('challenge', '2027-06-28', '1814223600000'),
  ('challenge', '2027-06-29', '1814310000000'),
  ('challenge', '2027-07-12', '1815433200000'),
  ('challenge', '2027-07-13', '1815519600000'),
  ('challenge', '2027-07-26', '1816642800000'),
  ('challenge', '2027-07-27', '1816729200000'),
  ('challenge', '2027-08-09', '1817852400000'),
  ('challenge', '2027-08-10', '1817938800000'),
  ('challenge', '2027-08-23', '1819062000000'),
  ('challenge', '2027-08-24', '1819148400000'),
  ('challenge', '2027-09-20', '1821481200000'),
  ('challenge', '2027-09-21', '1821567600000'),
  ('challenge', '2027-10-04', '1822690800000'),
  ('challenge', '2027-10-05', '1822777200000'),
  ('challenge', '2027-10-18', '1823900400000'),
  ('challenge', '2027-10-19', '1823986800000'),
  ('challenge', '2027-11-01', '1825110000000'),
  ('challenge', '2027-11-02', '1825196400000'),
  ('challenge', '2027-11-15', '1826323200000'),
  ('challenge', '2027-11-16', '1826409600000'),
  ('challenge', '2027-12-06', '1827532800000'),
  ('challenge', '2027-12-07', '1827619200000')
), sessions as (
  select e.id, d.day::date, d.occurrence,
         (d.day::date + time '19:00') at time zone 'America/New_York' as starts_at
  from dates d join events e on e.slug = d.slug
)
insert into live_sessions (event_id, session_date, zoom_occurrence_id, starts_at, ends_at)
select id, day, occurrence, starts_at, starts_at + interval '120 minutes' from sessions;

-- Keep identity values in the RPC body, including on retries. The unique
-- index decides races. A duplicate keeps its original consent and token.
create function register_live(p_registration jsonb)
returns table (seat_id uuid, seat_token text, ready boolean, created boolean)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v registrants%rowtype := jsonb_populate_record(null::registrants, p_registration);
begin
  if not exists (
    select 1 from live_sessions s join events e on e.id = s.event_id
    where e.slug = 'ailg-l' and e.join_mode = 'zoom' and s.event_id = v.event_id
      and s.session_date = v.session_date and s.ends_at > now()
  ) then return; end if;
  -- Serialize uses of the same site ID, even for different seats. A retry
  -- cannot make a confirmation page resolve to somebody else's registration.
  if v.site_registration_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v.site_registration_id::text, 0));
    if exists (
      select 1 from registrants r
      where (r.site_registration_id = v.site_registration_id or r.id = (
        select a.registrant_id from live_registration_aliases a where a.site_registration_id = v.site_registration_id
      )) and (r.event_id, r.session_date, r.email) is distinct from (v.event_id, v.session_date, v.email)
    ) then
      raise exception using errcode = 'PT409', message = 'Registration conflict';
    end if;
  end if;
  return query
    insert into registrants as r (event_id, session_date, token, first_name, email, email_hash, phone,
      source, site_registration_id, attribution, consent_version, consent_text, sms_consent, zoom_retry_at)
    values (v.event_id, v.session_date, v.token, v.first_name, v.email, v.email_hash, v.phone,
      v.source, v.site_registration_id, v.attribution, v.consent_version, v.consent_text, v.sms_consent, now())
    on conflict (event_id, session_date, email) where email is not null do nothing
    returning r.id, r.token, false, true;
  if not found then
    if v.site_registration_id is not null then
      insert into live_registration_aliases (site_registration_id, registrant_id)
        select v.site_registration_id, r.id from registrants r
        where r.event_id = v.event_id and r.session_date = v.session_date and r.email = v.email
          and r.site_registration_id is distinct from v.site_registration_id
        on conflict do nothing;
    end if;
    return query select r.id, r.token, r.zoom_join_url is not null, false
      from registrants r where r.event_id = v.event_id and r.session_date = v.session_date and r.email = v.email;
  end if;
end $$;
revoke all on function register_live(jsonb) from public, anon, authenticated;
grant execute on function register_live(jsonb) to service_role;

-- Keep tokens out of query strings and restrict the answer to a live seat.
create function save_live_answer(p_token text, p_want text)
returns boolean language sql security invoker set search_path = public, pg_temp as $$
  with changed as (
    update registrants r set want = p_want from events e
      where r.event_id = e.id and e.slug = 'ailg-l' and e.join_mode = 'zoom' and r.token = p_token
      returning r.id
  )
  select exists (select 1 from changed);
$$;
revoke all on function save_live_answer(text, text) from public, anon, authenticated;
grant execute on function save_live_answer(text, text) to service_role;

-- Both the request and cron take the same lease before calling Zoom.
-- A crashed worker leaves a retry, never a permanently claimed row.
create function claim_live_zoom(p_id uuid default null)
returns table (id uuid, email text, first_name text, webinar text, occurrence text, retry boolean, lease timestamptz)
language sql security invoker set search_path = public, pg_temp as $$
  with candidate as (
    select r.id, r.zoom_attempts as attempts, e.zoom_webinar_id, s.zoom_occurrence_id
    from registrants r join events e on e.id = r.event_id
    join live_sessions s on s.event_id = r.event_id and s.session_date = r.session_date
    where e.join_mode = 'zoom' and e.slug = 'ailg-l' and s.ends_at > now()
      and r.zoom_join_url is null and r.zoom_retry_at <= now() and r.email is not null
      and (p_id is null or r.id = p_id)
    order by r.zoom_retry_at, r.id
    limit 1 for update of r skip locked
  )
  update registrants r
     set zoom_retry_at = now() + interval '5 minutes'
    from candidate c where r.id = c.id
  returning r.id, r.email, r.first_name, c.zoom_webinar_id, c.zoom_occurrence_id, c.attempts is not null, r.zoom_retry_at;
$$;
revoke all on function claim_live_zoom(uuid) from public, anon, authenticated;
grant execute on function claim_live_zoom(uuid) to service_role;

-- Only actual registration POSTs use quota. Recoveries and OAuth failures
-- never spend an attempt. Count across sessions of the same webinar.
create function reserve_zoom_post(p_id uuid, p_lease timestamptz)
returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  seat registrants%rowtype;
  attempts timestamptz[];
begin
  select * into seat from registrants r where r.id = p_id and r.zoom_retry_at = p_lease
    and p_lease > now() and r.zoom_join_url is null for update;
  if not found then return false; end if;
  select array_agg(t order by t desc) into attempts
  from registrants r cross join lateral unnest(r.zoom_attempts) t
  where r.event_id = seat.event_id and r.email = seat.email and t > now() - interval '24 hours';
  if cardinality(attempts) >= 3 then
    update registrants set zoom_retry_at = attempts[3] + interval '24 hours' where id = p_id;
    return false;
  end if;
  update registrants set zoom_attempts = array_prepend(now(), seat.zoom_attempts[1:2]) where id = p_id;
  return true;
end $$;
revoke all on function reserve_zoom_post(uuid, timestamptz) from public, anon, authenticated;
grant execute on function reserve_zoom_post(uuid, timestamptz) to service_role;
