set local lock_timeout = '3s';

-- No assigned night. -infinity cannot collide with any dated seat or be picked
-- by a date window. The placeholder token cannot pass a room token check.
alter table registrants add column silent boolean not null default false,
  add constraint silent_placeholder check (not silent or
    (session_date = '-infinity' and email is not null and token like 'silent:%'
     and site_registration_id is null and zoom_retry_at is null)) not valid;
-- Main runs supabase/087_recording_identity.sql separately outside a transaction.

-- Preserve the installed outcome rules, grants and session_metrics dependency.
do $$
declare v text := rtrim(pg_get_viewdef('public.registrant_outcomes'::regclass), E'; \n');
begin
  if v not like '%registrants r%' or v like '%WHERE r.silent%' then
    raise exception 'Unexpected registrant_outcomes definition';
  end if;
  execute 'create or replace view public.registrant_outcomes as ' || v || ' where not r.silent';
end $$;

-- One transaction for an open reservation or its activation. Concurrent taps
-- serialize per identity. A regular registration can still win the dated index.
create function recording_seat(p_slug text, p_person jsonb, p_date date, p_token text default null)
returns text language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  eid uuid;
  addr text := lower(trim(p_person->>'email'));
  saved text;
  held uuid;
  activated uuid;
  registration_tag text;
begin
  select id,nullif(tags->>'registered','') into strict eid,registration_tag from events where slug=p_slug and slug in ('ailg-r','kai-r') and join_mode is distinct from 'zoom';
  if not isfinite(p_date) or p_date is null or nullif(addr,'') is null then raise exception 'Invalid reservation'; end if;
  perform pg_advisory_xact_lock(hashtextextended(eid::text || addr, 0));
  select id into held from registrants where event_id=eid and email=addr and silent for update;
  select token into saved from registrants where event_id=eid and email=addr
    and not silent and (session_date=p_date or (p_token is null and session_date>p_date))
    order by session_date limit 1;
  if found then
    delete from registrants where id=held and silent;
    return case when p_token is not null then saved end;
  end if;
  if p_token is null and held is not null then return null; end if;
  begin
    if held is not null then
      update registrants set session_date=p_date, silent=false, token=p_token, created_at=now()
        where id=held returning token,id into saved,activated;
    else
      insert into registrants(event_id,email,email_hash,first_name,phone,source,session_date,token,silent)
      values(eid,addr,p_person->>'email_hash',p_person->>'first_name',nullif(p_person->>'phone',''),'email',
        case when p_token is null then '-infinity'::date else p_date end,
        coalesce(p_token,'silent:'||gen_random_uuid()),p_token is null) returning token,id into saved,activated;
    end if;
  exception when unique_violation then
    select token into saved from registrants where event_id=eid and email=addr and session_date=p_date;
    if not found then raise; end if;
    delete from registrants where id=held and silent;
  end;
  -- A tap opens a room. Mark only a newly activated seat as handled before
  -- any outcome worker can see it. Never suppress a concurrent form signup.
  if p_token is not null and activated is not null and registration_tag is not null then
    insert into outcome_tags(registrant_id,tag) values(activated,registration_tag) on conflict do nothing;
  end if;
  return case when p_token is not null then saved end;
end $$;
revoke all on function recording_seat(text,jsonb,date,text) from public,anon,authenticated;
grant execute on function recording_seat(text,jsonb,date,text) to service_role;

-- Codes are opaque bearer credentials. Never expose a listing to the browser.
create table invitation_links (
  code text primary key check(code ~ '^[A-Za-z0-9]{11}$'),
  kind text not null check(kind in ('ailg-r','kai-r','resume','ailg-l','kai-live','challenge')),
  email text not null,
  first_name text not null,
  phone text not null,
  scope text not null,
  resume_seconds integer,
  expires_at timestamptz not null,
  unique(email,kind,scope)
);
alter table invitation_links enable row level security;

-- Preserve the code on retries, including two simultaneous first signups.
create function save_invitations(p_links jsonb) returns setof invitation_links
language sql security invoker set search_path = public, pg_temp as $$
  insert into invitation_links as l
    select * from jsonb_populate_recordset(null::invitation_links,p_links)
    order by email,kind,scope
  on conflict(email,kind,scope) do update set
    first_name=excluded.first_name,phone=excluded.phone,
    code=case when l.expires_at<=now() then excluded.code else l.code end,
    expires_at=excluded.expires_at,resume_seconds=excluded.resume_seconds
  returning l.*
$$;

-- Only the POST resolves a code. Network keys are daily HMACs of an IPv4
-- address or IPv6 /64. Successful opens never update the counters.
create table invitation_attempts (
  bucket text primary key, minute timestamptz not null, attempts int not null
);
alter table invitation_attempts enable row level security;
create index invitation_attempt_minute on invitation_attempts(minute);
create function resolve_invitation(p_code text,p_bucket text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  slot timestamptz := date_trunc('minute',now());
  link invitation_links%rowtype;
  misses int;
begin
  if p_bucket is null or p_bucket !~ '^[0-9a-f]{64}$' then raise exception 'Invalid invitation bucket'; end if;
  -- Serialize guesses within a network, including when it has no counter yet.
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,165));
  if exists(select from invitation_attempts where bucket=p_bucket and minute=slot and attempts>=20) then
    return '{"throttled":true}'::jsonb;
  end if;
  select * into link from invitation_links where code=p_code and expires_at>now();
  if found then return jsonb_build_object('invitation',to_jsonb(link)); end if;

  insert into invitation_attempts as a values('global',slot,1)
    on conflict(bucket) do update set minute=slot,
      attempts=case when a.minute=slot then a.attempts+1 else 1 end
    returning attempts into misses;
  if misses=1 then
    delete from invitation_attempts where minute < slot-interval '1 day';
  end if;
  insert into invitation_attempts as a values(p_bucket,slot,1)
    on conflict(bucket) do update set minute=slot,
      attempts=case when a.minute=slot then a.attempts+1 else 1 end;
  -- One log alert per spike. Never lock every network out on a global miss surge.
  return jsonb_build_object('alert',misses=100);
end $$;
revoke all on invitation_links,invitation_attempts from anon,authenticated,public;
grant all on invitation_links,invitation_attempts to service_role;
revoke all on function save_invitations(jsonb),resolve_invitation(text,text) from public,anon,authenticated;
grant execute on function save_invitations(jsonb),resolve_invitation(text,text) to service_role;

-- Only the first new live seat queues an AC update. A lost after() callback
-- can be retried by the next-event worker without replaying registration.
create table invitation_confirmations (
  seat_id uuid primary key references registrants(id) on delete cascade,
  starts_at timestamptz not null,
  retry_at timestamptz not null default now()
);
alter table invitation_confirmations enable row level security;
revoke all on invitation_confirmations from public,anon,authenticated;
grant all on invitation_confirmations to service_role;
create index invitation_confirmations_retry on invitation_confirmations(retry_at);

create function claim_invitation_confirmation(p_id uuid)
returns table(seat_id uuid, email text, token text, kind text, session_date date, starts_at timestamptz)
language sql security invoker set search_path = public, pg_temp as $$
  with candidate as (
    select q.seat_id,r.email,r.token,e.slug,r.session_date,q.starts_at
    from invitation_confirmations q join registrants r on r.id=q.seat_id
    join events e on e.id=r.event_id
    join live_sessions s on s.event_id=r.event_id and s.session_date=r.session_date
    where (p_id is null or q.seat_id=p_id) and q.retry_at<=now()
      and s.status='On' and s.starts_at=q.starts_at and q.starts_at>now()
      and not r.silent and r.blocked_at is null
    order by q.retry_at limit 1 for update of q skip locked
  )
  update invitation_confirmations q set retry_at=now()+interval '5 minutes'
    from candidate c where q.seat_id=c.seat_id
    returning q.seat_id,c.email,c.token,c.slug,c.session_date,c.starts_at
$$;
revoke all on function claim_invitation_confirmation(uuid) from public,anon,authenticated;
grant execute on function claim_invitation_confirmation(uuid) to service_role;

-- A click is a real request for the advertised date, never new SMS consent.
-- Avoid the form RPCs' consent upsert on conflicts. Lock both Challenge nights
-- before making either seat. Existing seats and original receipts are retained.
create function register_invited_live(p_code text, p_hash text, p_tokens text[])
returns table(seat_id uuid,seat_token text,ready boolean,created boolean,night int)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  link invitation_links%rowtype;
  occurrence live_sessions%rowtype;
  saved registrants%rowtype;
  nights int;
begin
  select * into link from invitation_links where code=p_code and expires_at>now()
    and kind in ('ailg-l','kai-live','challenge') for share;
  if not found then return; end if;
  select s.* into occurrence from live_sessions s join events e on e.id=s.event_id
    where e.slug=link.kind and e.join_mode='zoom' and s.status='On'
      and s.session_date=link.scope::date and s.starts_at=link.expires_at and s.starts_at>now()
    for share of s;
  if not found then return; end if;
  nights := 1;
  if link.kind='challenge' then
    if occurrence.session is distinct from 'd1' or extract(isodow from occurrence.session_date)<>1 then return; end if;
    perform 1 from live_sessions b where b.event_id=occurrence.event_id
      and b.session_date=occurrence.session_date+1 and b.session='d2'
      and b.status='On' and b.starts_at>occurrence.ends_at for share;
    if not found then return; end if;
    nights := 2;
  end if;
  for i in 1..nights loop
    insert into registrants(event_id,session_date,token,first_name,email,email_hash,phone,source,
      attribution,sms_consent,zoom_retry_at)
    values(occurrence.event_id,occurrence.session_date+(i-1),p_tokens[i],link.first_name,link.email,
      p_hash,nullif(link.phone,''),'email','{"src":"one-tap"}',false,now())
    on conflict(event_id,session_date,email) where email is not null do nothing
    returning * into saved;
    created := found;
    if not created then
      select * into strict saved from registrants where event_id=occurrence.event_id
        and session_date=occurrence.session_date+(i-1) and email=link.email for share;
    end if;
    if saved.blocked_at is not null then raise exception 'Seat unavailable'; end if;
    if created and i=1 then
      insert into invitation_confirmations(seat_id,starts_at) values(saved.id,occurrence.starts_at);
    end if;
    seat_id := saved.id;
    seat_token := saved.token;
    ready := saved.zoom_join_url is not null;
    night := i;
    return next;
  end loop;
end $$;
revoke all on function register_invited_live(text,text,text[]) from public,anon,authenticated;
grant execute on function register_invited_live(text,text,text[]) to service_role;

-- Position of the daily sweep. A bounded invocation can resume mid-list.
create table invitation_sweep (
  id boolean primary key default true check (id),
  day date not null,
  source text not null,
  position int not null,
  complete boolean not null
);
alter table invitation_sweep enable row level security;
revoke all on invitation_sweep from public,anon,authenticated;
grant all on invitation_sweep to service_role;
