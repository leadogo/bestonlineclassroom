set local lock_timeout = '3s';

alter table live_sessions add column kaitlyn_bot_id uuid unique;

-- MAR-42 reads min(pressed_at) for booking by event and session date.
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
  confirmed integer not null check (confirmed >= 0),
  retry boolean not null,
  chat text check (chat in ('posted','removed','failed','off'))
);
create index live_control_history on live_control_presses(event_id, session_date, action, pressed_at);
alter table live_control_presses enable row level security;
revoke all on live_control_presses from public, anon, authenticated, service_role;
grant select, insert, update(chat) on live_control_presses to service_role;

-- Each attempt preserves its own result. Null reserves an in-flight seat.
create table live_control_results (
  press_id uuid references live_control_presses(id) on delete cascade,
  registrant_id uuid not null,
  result text check (result in ('tagged','skipped','error')),
  primary key (press_id, registrant_id)
);
alter table live_control_results enable row level security;
revoke all on live_control_results from public, anon, authenticated, service_role;
grant select, insert, update(result) on live_control_results to service_role;

-- Another registration for the same number may have joined during the send.
create function live_phone_seen(p_event uuid, p_day date, p_seat uuid, p_phone text)
returns boolean language sql stable security invoker set search_path = public, pg_temp as $$
  select exists (select from live_attendance_events a join registrants r on r.id=a.registrant_id
    where a.event_id=p_event and a.session_date=p_day and
      (r.id=p_seat or right(regexp_replace(r.phone,'[^0-9]','','g'),10)=right(p_phone,10)))
$$;
revoke all on function live_phone_seen(uuid,date,uuid,text) from public, anon, authenticated;
grant execute on function live_phone_seen(uuid,date,uuid,text) to service_role;

create function claim_live_send(p_event uuid, p_day date, p_actor uuid, p_action text, p_feed text, p_ids uuid[],
  p_retry boolean default false, p_count integer default null)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  s live_sessions%rowtype;
  actor text;
  moment timestamptz;
  opens timestamptz;
  target uuid;
  eligible uuid[] := '{}';
  post_chat boolean := false;
begin
  select display_name into actor from team_members where id=p_actor and role='admin';
  if not found then return null; end if;
  -- Serialize just this session, including the first chat decision.
  select l.* into s from live_sessions l join events e on e.id=l.event_id
    where l.event_id=p_event and l.session_date=p_day and l.status<>'Vacation'
      and e.slug='ailg-l' and e.join_mode='zoom' for update of l;
  if not found then return null; end if;
  moment := clock_timestamp();
  opens := coalesce(s.zoom_starts_at,s.starts_at);
  if moment not between opens - interval '30 minutes' and coalesce(s.zoom_ends_at,s.ends_at) + interval '60 minutes'
    then return null; end if;

  if p_action='remove' then
    if p_retry or p_feed<>'bot' or s.kaitlyn_bot_id is null or cardinality(p_ids)<>0 then return null; end if;
  else
    if cardinality(p_ids)=0 or cardinality(p_ids)>p_count or p_feed not in ('zoom','clicks') or
       (p_action='rejoin' and (p_feed<>'zoom' or moment<opens or moment>=opens + interval '15 minutes'))
       then return null; end if;

    -- Membership can change while the admin confirms. Filter individual
    -- seats under the lock, never abort the rest of the room for one change.
    with prior as (
      select distinct on (r.id) r.id, right(regexp_replace(r.phone,'[^0-9]','','g'),10) phone, x.result
      from live_control_presses p join live_control_results x on x.press_id=p.id
        join registrants r on r.id=x.registrant_id
      where p.event_id=p_event and p.session_date=p_day and p.action=p_action
      order by r.id,p.pressed_at desc,p.id desc
    ), candidates as (
      select r.id,right(regexp_replace(r.phone,'[^0-9]','','g'),10) phone
      from registrants r where r.id=any(p_ids) and r.event_id=p_event and r.session_date=p_day
        and r.blocked_at is null and r.source<>'test' and r.sms_consent and r.email is not null
        and regexp_replace(r.phone,'[^0-9]','','g') ~ '^1?[2-9][0-9]{2}[2-9][0-9]{6}$'
    )
    select array(
      select distinct on (c.phone) c.id from candidates c
      where not exists (select from sms_opt_outs where cleared_at is null and phone_e164='+1'||c.phone)
        and not exists (select from prior p where p.phone=c.phone and p.id<>c.id)
        and case when p_retry then exists (select from prior p where p.id=c.id and p.result='error')
                 else not exists (select from prior p where p.id=c.id) end
      order by c.phone,c.id
    ) into eligible;

    if p_feed='clicks' then
      select array(select distinct registrant_id from link_clicks where event_id=p_event and session_date=p_day
        and registrant_id=any(eligible) and path='zoom' and outcome='live' and not bot
        and at between opens - interval '30 minutes' and moment) into eligible;
    elsif p_action='booking' then
      select array(select distinct registrant_id from (
        select distinct on (participant_key) registrant_id,kind from live_attendance_events
          where event_id=p_event and session_date=p_day
          order by participant_key,occurred_at desc,event_ts desc,kind desc,id desc
      ) last_seen where kind='join' and registrant_id=any(eligible)) into eligible;
    else
      if not exists (select from live_attendance_events where event_id=p_event and session_date=p_day)
        then return null; end if;
      select array(select id from registrants where id=any(eligible)
        and not live_phone_seen(p_event,p_day,id,regexp_replace(phone,'[^0-9]','','g'))) into eligible;
    end if;
    if cardinality(eligible)=0 then return null; end if;
    post_chat := p_action='booking' and not p_retry and not exists (select from live_control_presses
      where event_id=p_event and session_date=p_day and action='booking');
  end if;
  insert into live_control_presses(event_id,session_date,actor_id,actor_name,action,feed,pressed_at,confirmed,retry)
    values(p_event,p_day,p_actor,actor,p_action,p_feed,moment,coalesce(p_count,cardinality(p_ids)),p_retry)
    returning id into target;
  insert into live_control_results(press_id,registrant_id) select target,unnest(eligible);
  return jsonb_build_object('id',target,'ids',eligible,'post_chat',post_chat);
end $$;
revoke all on function claim_live_send(uuid,date,uuid,text,text,uuid[],boolean,integer) from public, anon, authenticated;
grant execute on function claim_live_send(uuid,date,uuid,text,text,uuid[],boolean,integer) to service_role;

create function live_send_allowed(p_press uuid, p_seat uuid, p_phone text)
returns boolean language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  item live_control_presses%rowtype;
begin
  select p.* into item from live_control_presses p join live_control_results x on x.press_id=p.id
    where p.id=p_press and x.registrant_id=p_seat and x.result is null and p.pressed_at >= now() - interval '5 minutes';
  if not found then return false; end if;
  if item.action='rejoin' and live_phone_seen(item.event_id,item.session_date,p_seat,p_phone) then return false; end if;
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
