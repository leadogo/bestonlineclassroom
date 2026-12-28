-- MAR-46b. Reuse the 060 directory. A missing or cancelled night closes the pair.
set local lock_timeout = '3s';

create function challenge_pair(p_date date default null)
returns table (event_id uuid, seat_date date, starts_at timestamptz, ends_at timestamptz,
  day2_start timestamptz, day2_end timestamptz, title text, short_name text)
language sql security invoker set search_path = public, pg_temp as $$
  select e.id, a.session_date, a.starts_at, a.ends_at, b.starts_at, b.ends_at,
    coalesce(nullif(a.directory->>'title',''), e.full_title),
    coalesce(nullif(a.directory->>'short_name',''), e.short_name)
  from events e join live_sessions a on a.event_id=e.id
  join live_sessions b on b.event_id=e.id and b.session_date=a.session_date+1
  where e.slug='challenge' and e.join_mode='zoom' and extract(isodow from a.session_date)=1
    and a.status <> 'Vacation' and b.status <> 'Vacation' and b.starts_at > a.ends_at
    and case when p_date is null then a.starts_at > now() else a.session_date=p_date end
  order by a.starts_at limit 1 for share of a,b
$$;

-- Both seats commit together. As in 067, retries on the same site ID stay on
-- the original dates. The site ID and any aliases belong to Monday only.
create function challenge_register_live(p_registration jsonb)
returns table (seat_id uuid, seat_token text, ready boolean, created boolean, day2_id uuid,
  day2_ready boolean, day2_created boolean, seat_date date, starts_at timestamptz, ends_at timestamptz,
  day2_start timestamptz, day2_end timestamptz, title text, short_name text)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v registrants%rowtype := jsonb_populate_record(null::registrants, p_registration);
  original registrants%rowtype;
  pair record;
  saved registrants%rowtype;
  new_id uuid;
begin
  if v.site_registration_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v.site_registration_id::text, 0));
    select r.* into original from registrants r
    where r.site_registration_id=v.site_registration_id or r.id=(
      select a.registrant_id from live_registration_aliases a where a.site_registration_id=v.site_registration_id
    ) order by r.created_at desc limit 1;
    if found and (original.event_id,original.email) is distinct from
      ((select id from events where slug='challenge'),v.email) then
      raise exception using errcode='PT422', message='Invalid registration ID';
    end if;
  end if;
  select * into pair from challenge_pair(original.session_date);
  if not found then return; end if;
  for i in 0..1 loop
    new_id := gen_random_uuid();
    insert into registrants as r (id,event_id,session_date,token,first_name,email,email_hash,phone,
      source,site_registration_id,attribution,consent_version,consent_text,sms_consent,
      consent_at,consent_received_at,consent_ip,consent_user_agent,consent_page_url,zoom_retry_at)
    values (new_id,pair.event_id,pair.seat_date+i,case when i=0 then v.token else p_registration->>'day2_token' end,
      v.first_name,v.email,v.email_hash,nullif(trim(v.phone),''),v.source,case when i=0 then v.site_registration_id end,
      v.attribution,v.consent_version,v.consent_text,v.sms_consent,v.consent_at,v.consent_received_at,
      v.consent_ip,v.consent_user_agent,v.consent_page_url,now())
    on conflict (event_id,session_date,email) where email is not null do update set
      phone=coalesce(excluded.phone,r.phone), consent_version=excluded.consent_version,
      consent_text=excluded.consent_text, sms_consent=excluded.sms_consent,
      consent_at=excluded.consent_at, consent_received_at=excluded.consent_received_at,
      consent_ip=excluded.consent_ip, consent_user_agent=excluded.consent_user_agent, consent_page_url=excluded.consent_page_url
    returning r.* into saved;
    if i=0 then
      seat_id := saved.id; seat_token := saved.token; ready := saved.zoom_join_url is not null; created := saved.id=new_id;
      if v.site_registration_id is not null and saved.site_registration_id is distinct from v.site_registration_id then
        insert into live_registration_aliases(site_registration_id,registrant_id)
          values(v.site_registration_id,saved.id) on conflict do nothing;
      end if;
    else
      day2_id := saved.id; day2_ready := saved.zoom_join_url is not null; day2_created := saved.id=new_id;
    end if;
  end loop;
  return query select seat_id,seat_token,ready,created,day2_id,day2_ready,day2_created,pair.seat_date,
    pair.starts_at,pair.ends_at,pair.day2_start,pair.day2_end,pair.title,pair.short_name;
end $$;

-- A calendar always starts on Monday. A human join moves to the existing
-- Tuesday seat after Monday closes, never to a different fortnight.
create function challenge_live_link(p_token text, p_zoom boolean default false)
returns table (seat_id uuid, event_id uuid, session_date date, starts_at timestamptz,
  ends_at timestamptz, short_name text, destination text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select r.id,r.event_id,r.session_date,case when p_zoom then coalesce(s.zoom_starts_at,s.starts_at) else s.starts_at end,
    case when p_zoom then coalesce(s.zoom_ends_at,s.ends_at) else s.ends_at end,
    coalesce(nullif(s.directory->>'short_name',''),e.short_name),
    case when p_zoom and coalesce(s.zoom_ends_at,s.ends_at)>now() then r.zoom_join_url end
  from registrants a join events e on e.id=a.event_id
  join live_sessions d on d.event_id=e.id and d.session_date=a.session_date
  join registrants r on r.event_id=e.id and r.email=a.email and r.session_date=a.session_date+
    case when p_zoom and coalesce(d.zoom_ends_at,d.ends_at)<=now() then 1 else 0 end
  join live_sessions s on s.event_id=e.id and s.session_date=r.session_date
  where a.token=p_token and extract(isodow from a.session_date)=1 and e.slug='challenge' and e.join_mode='zoom'
    and d.status <> 'Vacation' and s.status <> 'Vacation' and a.blocked_at is null and r.blocked_at is null
$$;

-- Same leased Zoom worker and survey as 072, scoped to this event.
do $$
declare
  signature text;
  definition text;
  prefix text;
begin
  foreach signature in array array['claim_live_zoom(uuid)','save_live_answer(text,text)'] loop
    definition := pg_get_functiondef(('public.' || signature)::regprocedure);
    prefix := 'CREATE OR REPLACE FUNCTION public.' || split_part(signature,'(',1) || '(';
    if not starts_with(definition,prefix) or position('SECURITY DEFINER' in definition)>0
        or position('e.slug = ''ailg-l''' in definition)=0 then
      raise exception 'Unexpected public.% definition', signature;
    end if;
    definition := replace(definition,prefix,'CREATE FUNCTION public.challenge_' || split_part(signature,'(',1) || '(');
    execute replace(definition,'e.slug = ''ailg-l''','e.slug = ''challenge''');
  end loop;
  foreach signature in array array['challenge_pair(date)','challenge_register_live(jsonb)','challenge_live_link(text,boolean)',
      'challenge_claim_live_zoom(uuid)','challenge_save_live_answer(text,text)'] loop
    execute 'revoke all on function public.' || signature || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || signature || ' to service_role';
  end loop;
end $$;
