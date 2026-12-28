set local lock_timeout = '3s';

-- MAR-47 binds one bot to the scheduled occurrence.
alter table live_sessions add column kaitlyn_bot_id uuid unique;

-- One row is both a reservation and the audit entry. Unknown deliveries
-- remain reserved. MAR-42 uses the first booking press regardless of delivery.
create table live_control_presses (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  session_date date not null,
  foreign key (event_id, session_date) references live_sessions(event_id, session_date) on update cascade,
  action text not null check (action in ('booking','rejoin','remove')),
  feed text not null check (feed in ('zoom','clicks','bot')),
  actor_id uuid not null,
  actor_name text not null,
  pressed_at timestamptz not null,
  recipients uuid[] not null,
  accepted integer check (accepted between 0 and cardinality(recipients)),
  chat text check (chat in ('posted','removed','failed','off'))
);
create index live_control_history on live_control_presses(event_id, session_date, action, pressed_at);
alter table live_control_presses enable row level security;
revoke all on live_control_presses from public, anon, authenticated, service_role;
grant select, insert, update(accepted,chat) on live_control_presses to service_role;

create function claim_live_send(p_event uuid, p_day date, p_actor uuid, p_action text, p_feed text, p_ids uuid[])
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  s live_sessions%rowtype;
  actor text;
  moment timestamptz;
  opens timestamptz;
  target uuid;
begin
  select display_name into actor from team_members where id=p_actor and role='admin';
  if not found then return null; end if;
  -- Serialize just this session. Do not hold locks during provider calls.
  select l.* into s from live_sessions l join events e on e.id=l.event_id
    where l.event_id=p_event and l.session_date=p_day and l.status<>'Vacation'
      and e.slug='ailg-l' and e.join_mode='zoom' for update of l;
  if not found then return null; end if;
  moment := clock_timestamp();
  opens := coalesce(s.zoom_starts_at,s.starts_at);
  if moment not between opens - interval '30 minutes' and coalesce(s.zoom_ends_at,s.ends_at) + interval '60 minutes'
    then return null; end if;

  if p_action='remove' then
    if p_feed<>'bot' or s.kaitlyn_bot_id is null or cardinality(p_ids)<>0 then return null; end if;
  else
    if cardinality(p_ids)=0 or p_feed not in ('zoom','clicks') or
       (p_action='rejoin' and (p_feed<>'zoom' or moment<opens or moment>=opens + interval '15 minutes'))
       then return null; end if;
    -- Different registrations can share a phone. Check after the session
    -- lock even when the other admin confirmed a different seat.
    if exists (select from live_control_presses p
      join registrants prior on prior.id=any(p.recipients)
      join registrants current_seat on current_seat.id=any(p_ids)
        and right(regexp_replace(current_seat.phone,'[^0-9]','','g'),10)
          = right(regexp_replace(prior.phone,'[^0-9]','','g'),10)
      where p.event_id=p_event and p.session_date=p_day and p.action=p_action) then return null; end if;

    -- Reject the entire confirmation if consent or attendance changed.
    if (select count(distinct right(regexp_replace(r.phone,'[^0-9]','','g'),10))
          from registrants r where r.id=any(p_ids) and r.event_id=p_event and r.session_date=p_day
          and r.blocked_at is null and r.source<>'test' and r.sms_consent and r.email is not null
          and regexp_replace(r.phone,'[^0-9]','','g') ~ '^1?[2-9][0-9]{2}[2-9][0-9]{6}$'
          and not exists (select from sms_opt_outs o where o.cleared_at is null
            and o.phone_e164='+1'||right(regexp_replace(r.phone,'[^0-9]','','g'),10))) <> cardinality(p_ids)
      then return null; end if;
    if p_feed='clicks' then
      if exists (select from unnest(p_ids) seat where not exists (select from link_clicks
          where event_id=p_event and session_date=p_day and registrant_id=seat and path='zoom'
            and outcome='live' and not bot and at between opens - interval '30 minutes' and moment))
        then return null; end if;
    elsif p_action='booking' then
      if (select count(distinct registrant_id) from (
        select distinct on (participant_key) registrant_id,kind from live_attendance_events
          where event_id=p_event and session_date=p_day
          order by participant_key,occurred_at desc,event_ts desc,kind desc,id desc
      ) last_seen where kind='join' and registrant_id=any(p_ids)) <> cardinality(p_ids) then return null; end if;
    elsif not exists (select from live_attendance_events where event_id=p_event and session_date=p_day)
       or exists (select from live_attendance_events where event_id=p_event and session_date=p_day and registrant_id=any(p_ids))
       then return null;
    end if;
  end if;
  insert into live_control_presses(event_id,session_date,actor_id,actor_name,action,feed,pressed_at,recipients)
    values(p_event,p_day,p_actor,actor,p_action,p_feed,moment,p_ids) returning id into target;
  return target;
end $$;
revoke all on function claim_live_send(uuid,date,uuid,text,text,uuid[]) from public, anon, authenticated;
grant execute on function claim_live_send(uuid,date,uuid,text,text,uuid[]) to service_role;

-- AC can take minutes to drain the list. Check STOP, consent, moderator
-- blocks and late joins again immediately before the tag request.
create function live_send_allowed(p_press uuid, p_seat uuid, p_phone text)
returns boolean language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  item live_control_presses%rowtype;
begin
  select * into item from live_control_presses where id=p_press and accepted is null
    and p_seat=any(recipients) and pressed_at >= now() - interval '5 minutes';
  if not found then return false; end if;
  if item.action='rejoin' and exists (select from live_attendance_events where event_id=item.event_id
     and session_date=item.session_date and registrant_id=p_seat) then return false; end if;
  return exists (
    select from registrants r join live_sessions s using(event_id,session_date)
      where r.id=p_seat and r.event_id=item.event_id and r.session_date=item.session_date
        and r.source<>'test' and r.blocked_at is null and r.sms_consent and s.status<>'Vacation'
        and now() between coalesce(s.zoom_starts_at,s.starts_at)-interval '30 minutes'
          and coalesce(s.zoom_ends_at,s.ends_at)+interval '60 minutes'
        and (item.action='booking' or now()<coalesce(s.zoom_starts_at,s.starts_at)+interval '15 minutes')
        and regexp_replace(r.phone,'[^0-9]','','g') in (right(p_phone,10),right(p_phone,11))
        and not exists (select from sms_opt_outs where phone_e164=p_phone and cleared_at is null)
  );
end $$;
revoke all on function live_send_allowed(uuid,uuid,text) from public, anon, authenticated;
grant execute on function live_send_allowed(uuid,uuid,text) to service_role;
