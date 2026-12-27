set local lock_timeout = '3s';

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
  add column zoom_recovery_cursor text,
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

-- Choose the session in the same transaction as the insert. A site retry
-- belongs to its original seat even if it arrives just after that session.
create function register_live(p_registration jsonb)
returns table (seat_id uuid, seat_token text, ready boolean, created boolean,
               seat_date date, starts_at timestamptz, ends_at timestamptz, title text, short_name text)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v registrants%rowtype := jsonb_populate_record(null::registrants, p_registration);
  original registrants%rowtype;
  live_event events%rowtype;
  occurrence live_sessions%rowtype;
  saved registrants%rowtype;
  new_id uuid := gen_random_uuid();
begin
  select * into live_event from events e where e.slug = 'ailg-l' and e.join_mode = 'zoom';
  if not found then return; end if;
  if v.site_registration_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v.site_registration_id::text, 0));
    select r.* into original from registrants r
      where r.site_registration_id = v.site_registration_id or r.id = (
        select a.registrant_id from live_registration_aliases a where a.site_registration_id = v.site_registration_id
      ) order by r.created_at desc limit 1;
    if found and (original.event_id, original.email) is distinct from (live_event.id, v.email) then
      raise exception using errcode = 'PT422', message = 'Invalid registration ID';
    end if;
  end if;
  select s.* into occurrence from live_sessions s
    where s.event_id = live_event.id and case when original.id is not null
      then s.session_date = original.session_date else s.ends_at > now() end
    order by s.starts_at limit 1;
  if not found then return; end if;

  -- Serialize repeats on the unique seat. Consent is one submission, including
  -- an explicit no. This never clears or bypasses the separate shared STOP list.
  insert into registrants as r (id, event_id, session_date, token, first_name, email, email_hash, phone,
    source, site_registration_id, attribution, consent_version, consent_text, sms_consent, zoom_retry_at)
  values (new_id, live_event.id, occurrence.session_date, v.token, v.first_name, v.email, v.email_hash, nullif(trim(v.phone), ''),
    v.source, v.site_registration_id, v.attribution, v.consent_version, v.consent_text, v.sms_consent, now())
  on conflict (event_id, session_date, email) where email is not null do update set
    phone = coalesce(excluded.phone, r.phone), consent_version = excluded.consent_version,
    consent_text = excluded.consent_text, sms_consent = excluded.sms_consent
  returning r.* into saved;
  if v.site_registration_id is not null and saved.site_registration_id is distinct from v.site_registration_id then
    insert into live_registration_aliases (site_registration_id, registrant_id)
      values (v.site_registration_id, saved.id) on conflict do nothing;
  end if;
  return query select saved.id, saved.token, saved.zoom_join_url is not null, saved.id = new_id,
    saved.session_date, occurrence.starts_at, occurrence.ends_at, live_event.full_title, live_event.short_name;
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
returns table (id uuid, email text, first_name text, webinar text, occurrence text, retry boolean, lease timestamptz, recovery_cursor text)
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
  returning r.id, r.email, r.first_name, c.zoom_webinar_id, c.zoom_occurrence_id, c.attempts is not null, r.zoom_retry_at, r.zoom_recovery_cursor;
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
