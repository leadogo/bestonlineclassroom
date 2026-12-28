set local lock_timeout = '3s';

-- 060 remains usable before the first sync. Keep the Sheet's advertised window
-- separate from the verified Zoom window for existing personal links.
alter table events add column directory jsonb;
alter table live_sessions
  add column status text not null default 'On' check (status in ('On','Vacation','Moved')),
  add column session text check (session in ('d1','d2')),
  add column booking_url text,
  add column directory jsonb,
  add column zoom_starts_at timestamptz,
  add column zoom_ends_at timestamptz,
  add column zoom_check text;

create table live_directory_alerts (issue text primary key, opened_at timestamptz not null default now());
alter table live_directory_alerts enable row level security;
revoke all on live_directory_alerts from public, anon, authenticated;
grant select,insert,delete,update on live_directory_alerts to service_role;

-- Only verified, existing webinar/occurrence pairs. An unknown row cannot
-- create a webinar, steal a date or redirect an existing personal link.
create function sync_live_directory(p_funnels jsonb, p_sessions jsonb) returns integer
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  f jsonb;
  r jsonb;
  old_row live_sessions%rowtype;
  new_date date;
  new_start timestamptz;
  changed integer := 0;
begin
  if jsonb_array_length(p_funnels) is distinct from 3 or
     (select count(distinct v->>'slug') from jsonb_array_elements(p_funnels) v) <> 3 or
     coalesce(jsonb_array_length(p_sessions),0) = 0 then raise exception 'Incomplete directory'; end if;
  for f in select * from jsonb_array_elements(p_funnels) loop
    update events set directory = f - 'slug', pitch_at_seconds = (f->>'pitch_offset_min')::integer * 60
      where slug = f->>'slug' and join_mode = 'zoom' and slug in ('ailg-l','kai-live','challenge')
        and (f->>'pitch_offset_min')::integer between 0 and 120;
    if not found then raise exception 'Invalid directory funnel'; end if;
  end loop;
  for r in select * from jsonb_array_elements(p_sessions) loop
    new_date := (r->>'date')::date;
    new_start := (new_date + (r->>'start_et')::time) at time zone 'America/New_York';
    if new_start <= now() then continue; end if;
    select s.* into strict old_row from live_sessions s join events e on e.id=s.event_id
      where e.join_mode='zoom' and e.slug in ('ailg-l','kai-live','challenge') and e.slug=r->>'slug'
        and e.zoom_webinar_id=r->>'zoom_webinar_id' and
          (s.zoom_occurrence_id=r->>'zoom_occurrence_id' or s.session_date=new_date)
      order by (s.zoom_occurrence_id=r->>'zoom_occurrence_id') desc limit 1 for update of s;
    if old_row.starts_at <= now() then continue; end if;
    -- Allow the next calendar day across New Year, including a repeat sync.
    if extract(year from new_date) <> extract(year from old_row.session_date)
       and new_date <> old_row.session_date + 1 then continue; end if;
    if (r->>'zoom_ends_at')::timestamptz <= (r->>'zoom_starts_at')::timestamptz
       or r->>'zoom_starts_at' is null or r->>'zoom_ends_at' is null then
      raise exception 'Invalid session window';
    end if;
    -- register_live and reseat_live_link take a share lock on this same session.
    -- Report the exact blocked occurrence so the writer can omit just that row.
    if r->>'status' = 'Vacation' and exists (
      select from registrants where event_id=old_row.event_id and session_date=old_row.session_date
    ) then
      raise exception using errcode='P5401', message='Cannot mark an occupied session Vacation',
        detail=concat(r->>'zoom_webinar_id','/',r->>'zoom_occurrence_id');
    end if;
    -- Main may rebuild Zoom on the advertised date. A different occurrence
    -- must never silently inherit personal URLs, pending seats or a recording.
    if r->>'zoom_occurrence_id' <> old_row.zoom_occurrence_id and
       ((r->>'zoom_starts_at')::timestamptz <> new_start or old_row.recording_url is not null or
        exists(select from registrants where event_id=old_row.event_id and session_date=old_row.session_date)) then
      raise exception 'Reconcile existing Zoom seats before switching occurrences';
    end if;
    if new_date <> old_row.session_date then
      if exists(select from registrants where event_id=old_row.event_id and session_date=new_date) then
        raise exception 'Occupied date';
      end if;
      update registrants set session_date=new_date where event_id=old_row.event_id and session_date=old_row.session_date;
    end if;
    update live_sessions set session_date=new_date, zoom_occurrence_id=r->>'zoom_occurrence_id',
      starts_at=new_start, ends_at=new_start + interval '120 minutes',
      status=r->>'status', session=nullif(r->>'session',''), booking_url=nullif(r->>'booking_url',''),
      directory=r - 'slug', zoom_starts_at=(r->>'zoom_starts_at')::timestamptz,
      zoom_ends_at=(r->>'zoom_ends_at')::timestamptz, zoom_check=r->>'zoom_check'
      where event_id=old_row.event_id and session_date=old_row.session_date;
    changed := changed + 1;
  end loop;
  return changed;
end $$;
revoke all on function sync_live_directory(jsonb,jsonb) from public, anon, authenticated;
grant execute on function sync_live_directory(jsonb,jsonb) to service_role;

-- Preserve the existing RPC signatures and grants from 059/061/064/066.
create or replace function register_live(p_registration jsonb)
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
      then s.session_date = original.session_date else s.status <> 'Vacation' and s.starts_at > now() end
    order by s.starts_at limit 1 for share of s;
  if not found then return; end if;

  -- Serialize repeats on the unique seat. Consent is one submission, including
  -- an explicit no. This never clears or bypasses the separate shared STOP list.
  insert into registrants as r (id, event_id, session_date, token, first_name, email, email_hash, phone,
    source, site_registration_id, attribution, consent_version, consent_text, sms_consent,
    consent_at, consent_received_at, consent_ip, consent_user_agent, consent_page_url, zoom_retry_at)
  values (new_id, live_event.id, occurrence.session_date, v.token, v.first_name, v.email, v.email_hash, nullif(trim(v.phone), ''),
    v.source, v.site_registration_id, v.attribution, v.consent_version, v.consent_text, v.sms_consent,
    v.consent_at, v.consent_received_at, v.consent_ip, v.consent_user_agent, v.consent_page_url, now())
  on conflict (event_id, session_date, email) where email is not null do update set
    phone = coalesce(excluded.phone, r.phone), consent_version = excluded.consent_version,
    consent_text = excluded.consent_text, sms_consent = excluded.sms_consent,
    consent_at = excluded.consent_at, consent_received_at = excluded.consent_received_at,
    consent_ip = excluded.consent_ip,
    consent_user_agent = excluded.consent_user_agent, consent_page_url = excluded.consent_page_url
  returning r.* into saved;
  if v.site_registration_id is not null and saved.site_registration_id is distinct from v.site_registration_id then
    insert into live_registration_aliases (site_registration_id, registrant_id)
      values (v.site_registration_id, saved.id) on conflict do nothing;
  end if;
  return query select saved.id, saved.token, saved.zoom_join_url is not null, saved.id = new_id,
    saved.session_date, occurrence.starts_at, occurrence.ends_at, coalesce(nullif(occurrence.directory->>'title',''),live_event.full_title),
    coalesce(nullif(occurrence.directory->>'short_name',''),live_event.short_name);
end $$;

create or replace function live_link(p_token text, p_zoom boolean default false)
returns table (seat_id uuid, event_id uuid, session_date date, starts_at timestamptz,
               ends_at timestamptz, short_name text, destination text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select r.id, r.event_id, r.session_date, case when p_zoom then coalesce(s.zoom_starts_at,s.starts_at) else s.starts_at end,
         case when p_zoom then coalesce(s.zoom_ends_at,s.ends_at) else s.ends_at end,
         coalesce(nullif(s.directory->>'short_name',''),e.short_name),
         case when p_zoom and coalesce(s.zoom_ends_at,s.ends_at) > now() then r.zoom_join_url end
    from registrants r join events e on e.id = r.event_id
    join live_sessions s on s.event_id = r.event_id and s.session_date = r.session_date
    where r.token = p_token and s.status <> 'Vacation' and r.blocked_at is null and e.slug = 'ailg-l' and e.join_mode = 'zoom'
$$;

create or replace function claim_live_zoom(p_id uuid default null)
returns table (id uuid, email text, first_name text, webinar text, occurrence text, retry boolean, lease timestamptz, recovery_cursor text)
language sql security invoker set search_path = public, pg_temp as $$
  with candidate as (
    select r.id, r.zoom_attempts as attempts, e.zoom_webinar_id, s.zoom_occurrence_id
    from registrants r join events e on e.id = r.event_id
    join live_sessions s on s.event_id = r.event_id and s.session_date = r.session_date
    where e.join_mode = 'zoom' and e.slug = 'ailg-l' and s.status <> 'Vacation' and coalesce(s.zoom_ends_at,s.ends_at) > now()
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

create or replace function reseat_live_link(p_token text, p_new_token text)
returns table (seat_id uuid, event_id uuid, session_date date, starts_at timestamptz,
               ends_at timestamptz, short_name text, destination text)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  original registrants%rowtype;
  tonight date;
  created_id uuid;
begin
  select r.* into original from live_link(p_token,true) l
    join registrants r on r.id = l.seat_id
    where l.ends_at <= now() and r.email is not null and r.blocked_at is null
    for update of r;
  if not found then return; end if;

  select s.session_date into tonight from live_sessions s
    where s.event_id = original.event_id and s.session_date > original.session_date
      and s.status <> 'Vacation' and coalesce(s.zoom_starts_at,s.starts_at) <= now() + interval '15 minutes'
      and coalesce(s.zoom_ends_at,s.ends_at) > now()
    order by coalesce(s.zoom_starts_at,s.starts_at) limit 1 for share of s;
  if not found then return; end if;

  -- The new seat does not carry the phone, so the insert trigger alone
  -- cannot catch a phone-only block added after the original registration.
  if client_wall_hit(original.email, original.email_hash, original.phone) then return; end if;

  -- The unique event/date/email index also covers a concurrent sign-up or
  -- another old link. Never reset an existing lease, blocked seat or Zoom URL.
  insert into registrants(event_id, session_date, token, first_name, email, email_hash, source, moved_in_at)
    values(original.event_id, tonight, p_new_token, original.first_name, original.email, original.email_hash, original.source, now())
    on conflict do nothing returning id into created_id;
  -- The insert trigger can block a new seat. Only queue an allowed one.
  if created_id is not null then
    update registrants set zoom_retry_at = now() where id = created_id and blocked_at is null;
  end if;

  return query select l.* from registrants r
    cross join lateral live_link(r.token, true) l
    where r.event_id = original.event_id and r.session_date = tonight and r.email = original.email;
end $$;
