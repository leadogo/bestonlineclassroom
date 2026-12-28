set local lock_timeout = '3s';

-- Classroom API receipt time for the same submission as the site's consent_at.
-- No backfill for previous submissions or recorded events.
alter table registrants add column consent_received_at timestamptz;

-- 062 upsert with the receipt time included on both insert and repeat.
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
      then s.session_date = original.session_date else s.ends_at > now() end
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
revoke all on function register_live(jsonb) from public, anon, authenticated;
grant execute on function register_live(jsonb) to service_role;

create index link_clicks_calendar_seat_provider on link_clicks (registrant_id, src, at desc)
  where path = 'calendar';

-- Serialize taps across app instances. Only a counted tap starts a new window.
create function dedupe_calendar_tap() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.registrant_id::text || ':' || new.src, 0));
  if exists (select 1 from link_clicks
             where path = 'calendar' and registrant_id = new.registrant_id and src = new.src
               and at > new.at - interval '10 minutes') then
    return null;
  end if;
  return new;
end $$;
revoke all on function dedupe_calendar_tap() from public, anon, authenticated;
create trigger dedupe_calendar_tap before insert on link_clicks
  for each row when (new.path = 'calendar' and new.registrant_id is not null and new.src is not null)
  execute function dedupe_calendar_tap();
