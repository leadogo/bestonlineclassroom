begin;
set local lock_timeout = '3s';
-- Stop live sign-ups and restore the previous application before rolling back.
lock table registrants in access exclusive mode;
do $$ begin
  if exists (select 1 from registrants where consent_at is not null or consent_ip is not null
             or consent_user_agent is not null or consent_page_url is not null) then
    raise exception 'Archive and clear live consent evidence before rolling back 062';
  end if;
end $$;

-- Restore 059 and 061 without changing the service-role grants.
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

create or replace function allow_live_recovery(p_network text, p_recipient text)
returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  k text;
  n integer;
begin
  delete from live_link_limits where expires_at <= now();
  -- Always take the network lock first. Denied networks cannot fill the recipient table.
  foreach k in array array['ip:' || p_network, 'email:' || p_recipient] loop
    insert into live_link_limits as l values (k, now() + interval '15 minutes', 1)
    on conflict (bucket) do update set attempts = l.attempts + 1
    returning attempts into n;
    if (k like 'ip:%' and n > 30) or (k like 'email:%' and n > 3) then return false; end if;
  end loop;
  return true;
end $$;
revoke all on function allow_live_recovery(text, text) from public, anon, authenticated;
grant execute on function allow_live_recovery(text, text) to service_role;

alter table registrants
  drop column consent_at, drop column consent_ip,
  drop column consent_user_agent, drop column consent_page_url;
do $$ begin
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '062_live_consent.sql';
  end if;
end $$;
commit;
