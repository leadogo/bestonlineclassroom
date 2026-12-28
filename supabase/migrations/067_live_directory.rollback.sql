begin;
set local lock_timeout = '3s';
do $$ begin
  if exists(select from live_sessions where directory is not null or status <> 'On')
    or exists(select from events where directory is not null) then
    raise exception 'Archive and reconcile the synced directory before rollback';
  end if;
end $$;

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
      then s.session_date = original.session_date else s.starts_at > now() end
    order by s.starts_at limit 1;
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
    saved.session_date, occurrence.starts_at, occurrence.ends_at, live_event.full_title, live_event.short_name;
end $$;

create or replace function live_link(p_token text, p_zoom boolean default false)
returns table (seat_id uuid, event_id uuid, session_date date, starts_at timestamptz,
               ends_at timestamptz, short_name text, destination text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select r.id, r.event_id, r.session_date, s.starts_at, s.ends_at, e.short_name,
         case when p_zoom and s.ends_at > now() then r.zoom_join_url end
    from registrants r join events e on e.id = r.event_id
    join live_sessions s on s.event_id = r.event_id and s.session_date = r.session_date
    where r.token = p_token and r.blocked_at is null and e.slug = 'ailg-l' and e.join_mode = 'zoom'
$$;

create or replace function claim_live_zoom(p_id uuid default null)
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

create or replace function reseat_live_link(p_token text, p_new_token text)
returns table (seat_id uuid, event_id uuid, session_date date, starts_at timestamptz,
               ends_at timestamptz, short_name text, destination text)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  original registrants%rowtype;
  tonight date;
  created_id uuid;
begin
  select r.* into original from live_link(p_token) l
    join registrants r on r.id = l.seat_id
    where l.ends_at <= now() and r.email is not null and r.blocked_at is null
    for update of r;
  if not found then return; end if;

  select s.session_date into tonight from live_sessions s
    where s.event_id = original.event_id and s.session_date > original.session_date
      and s.starts_at <= now() + interval '15 minutes' and s.ends_at > now()
    order by s.starts_at limit 1;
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

drop function sync_live_directory(jsonb,jsonb);
drop table live_directory_alerts;
alter table live_sessions drop column status, drop column session, drop column booking_url,
  drop column directory, drop column zoom_starts_at, drop column zoom_ends_at, drop column zoom_check;
alter table events drop column directory;
delete from _migrations where name='067_live_directory.sql';
commit;
