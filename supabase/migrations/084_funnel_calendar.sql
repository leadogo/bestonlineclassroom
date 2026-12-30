-- MAR-117. No credentials, seed changes, grants to browsers or changes to 067 callers.
set local lock_timeout = '3s';

alter table live_sessions add column calendar_event_id text unique
  check (calendar_event_id ~ '^boc[a-f0-9]{32}$');
create table ailgr_off_days (
  date date primary key,
  source text not null default 'Daily Plan',
  updated_at timestamptz not null default now()
);
create table funnel_sync_lock (
  singleton boolean primary key default true check(singleton),
  run uuid not null, expires timestamptz not null
);
alter table ailgr_off_days enable row level security;
alter table funnel_sync_lock enable row level security;
revoke all on ailgr_off_days, funnel_sync_lock from public, anon, authenticated;
grant select,insert,delete on ailgr_off_days to service_role;
grant select,insert,update,delete on funnel_sync_lock to service_role;

-- A cron and a manual sync must not both initialize the same Google event.
create function claim_funnel_sync(p_run uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  insert into funnel_sync_lock(run,expires) values(p_run,now()+interval '90 seconds')
    on conflict(singleton) do update set run=excluded.run,expires=excluded.expires
    where funnel_sync_lock.expires < now();
  return found;
end $$;

create function funnel_snapshot() returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
  with live as (
    select id,slug,zoom_webinar_id from events
    where join_mode='zoom' and slug in ('ailg-l','kai-live','challenge')
  )
  select jsonb_build_object(
    'webinars',(select jsonb_object_agg(slug,zoom_webinar_id) from live),
    'sessions',(select jsonb_agg(jsonb_build_object(
      'slug',e.slug,'date',s.session_date,'start',s.starts_at,'status',s.status,'session',s.session,
      'occurrence',s.zoom_occurrence_id,'calendar_id',s.calendar_event_id,
      'occupied',exists(select from registrants r where r.event_id=e.id and r.session_date=s.session_date)
    ) order by s.session_date,e.slug) from live_sessions s join live e on e.id=s.event_id
      where s.session_date between '2027-01-01' and '2027-12-31' and s.starts_at>now()),
    'days',array(select date from ailgr_off_days),
    'recorded_seats',array(select distinct r.session_date from registrants r join events e on e.id=r.event_id
      where e.slug in ('ailg-r','kai-r') and r.session_date >= (now() at time zone 'America/New_York')::date)
  )
$$;

-- A narrow overload of 067. No event settings, times, seat moves, or occurrence replacements.
create function sync_live_directory(p_run uuid,p_changes jsonb,p_days jsonb) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  change record;
  target uuid;
begin
  perform from funnel_sync_lock where run=p_run and expires>now() for update;
  if not found then raise exception 'Expired sync'; end if;
  if jsonb_array_length(p_days) + (select count(*) from jsonb_array_elements(p_changes) c
      where c->>'status' is distinct from c->>'previous') > 5 then
    raise exception 'Too many schedule changes';
  end if;
  for change in select * from jsonb_to_recordset(p_changes) as c(
    slug text,date date,occurrence text,previous text,previous_id text,status text,calendar_id text)
  loop
    select s.event_id into strict target from live_sessions s join events e on e.id=s.event_id
      where e.slug=change.slug and e.slug in ('ailg-l','kai-live','challenge') and e.join_mode='zoom'
        and s.session_date=change.date and s.starts_at>now() and s.status=change.previous
        and s.zoom_occurrence_id=change.occurrence and s.calendar_event_id is not distinct from change.previous_id
      for update of s;
    -- Registration takes a share lock on the same row. Recheck after acquiring it.
    if change.status='Vacation' and exists (
      select from registrants where event_id=target and session_date=change.date
    ) then
      raise exception using errcode='P5401',message='Cannot close an occupied session';
    end if;
    update live_sessions set status=change.status,calendar_event_id=change.calendar_id
      where event_id=target and session_date=change.date;
  end loop;
  for change in select * from jsonb_to_recordset(p_days) as d(date date,closed boolean) loop
    if change.closed then
      if exists (select from registrants r join events e on r.event_id=e.id
        where e.slug in ('ailg-r','kai-r') and r.session_date=change.date
          and r.session_date >= (now() at time zone 'America/New_York')::date) then
        raise exception using errcode='P5401',message='Cannot close an occupied recorded session';
      end if;
      insert into ailgr_off_days(date) values(change.date);
    else
      delete from ailgr_off_days where date=change.date;
      if not found then raise exception 'Stale off days'; end if;
    end if;
  end loop;
end $$;

revoke all on function claim_funnel_sync(uuid),funnel_snapshot(),sync_live_directory(uuid,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function claim_funnel_sync(uuid),funnel_snapshot(),sync_live_directory(uuid,jsonb,jsonb)
  to service_role;
