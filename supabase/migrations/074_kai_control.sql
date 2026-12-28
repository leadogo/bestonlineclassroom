set local lock_timeout = '3s';

-- MAR-85. Keep 069 unchanged and reuse its logs and final consent check.
-- The internal action 'booking' is the pitch, a checkout for Katherine.
create function kai_claim_live_send(p_event uuid, p_day date, p_actor uuid, p_action text, p_feed text, p_ids uuid[],
  p_retry boolean, p_count integer, p_chat_only boolean, p_bot uuid)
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
      and e.slug='kai-live' and e.join_mode='zoom' for update of l;
  if not found then return null; end if;
  if p_chat_only is null or p_retry is null or p_count is null or p_ids is null
    or p_action is null or p_action not in ('booking','rejoin','remove') or p_feed is null then return null; end if;
  if p_action in ('booking','remove') and (p_bot is null or p_bot is distinct from s.kaitlyn_bot_id)
    then return null; end if;
  if p_chat_only and (p_action <> 'booking' or p_retry or p_feed <> 'zoom') then return null; end if;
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
  -- Reserve the single chat post under the same session lock. During the
  -- messaging pause no individual is marked sent or queued for retry.
  if p_chat_only then
    if not post_chat then return null; end if;
    eligible := '{}';
    p_count := 0;
  end if;
  insert into live_control_presses(event_id,session_date,actor_id,actor_name,action,feed,pressed_at,confirmed,retry)
    values(p_event,p_day,p_actor,actor,p_action,p_feed,moment,coalesce(p_count,cardinality(p_ids)),p_retry)
    returning id into target;
  insert into live_control_results(press_id,registrant_id) select target,unnest(eligible);
  return jsonb_build_object('id',target,'ids',eligible,'post_chat',post_chat);
end $$;
revoke all on function kai_claim_live_send(uuid,date,uuid,text,text,uuid[],boolean,integer,boolean,uuid) from public, anon, authenticated;
grant execute on function kai_claim_live_send(uuid,date,uuid,text,text,uuid[],boolean,integer,boolean,uuid) to service_role;
