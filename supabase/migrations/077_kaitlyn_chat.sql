set local lock_timeout = '3s';

-- No attendee text, email or display names. The participant ID is local to the webinar.
create table kaitlyn_zoom_messages (
  bot_id uuid references live_sessions(kaitlyn_bot_id),
  message_id text,
  participant bigint not null,
  reserved_at timestamptz,
  primary key (bot_id, message_id)
);
create index kaitlyn_zoom_recent on kaitlyn_zoom_messages(bot_id, reserved_at desc) where reserved_at is not null;
alter table kaitlyn_zoom_messages enable row level security;
revoke all on kaitlyn_zoom_messages from public, anon, authenticated, service_role;
grant select, insert, delete, update(reserved_at) on kaitlyn_zoom_messages to service_role;

-- Both the intake and the final check after classification require a current, non-removed live bot.
create function kaitlyn_zoom_room(p_bot uuid) returns text
language sql security invoker set search_path = public, pg_temp as $$
  select e.slug from live_sessions s join events e on e.id=s.event_id
  where s.kaitlyn_bot_id=p_bot and not s.kaitlyn_stopped and s.status<>'Vacation'
    and e.join_mode='zoom' and e.slug in ('ailg-l','kai-live','challenge') and e.zoom_webinar_id is not null
    and now() >= coalesce(s.zoom_starts_at,s.starts_at) - interval '10 minutes'
    and now() < coalesce(s.zoom_ends_at,s.ends_at)
$$;

create function claim_kaitlyn_message(p_bot uuid, p_message text, p_participant bigint) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  room text := kaitlyn_zoom_room(p_bot);
begin
  if room is null then return null; end if;
  insert into kaitlyn_zoom_messages(bot_id,message_id,participant) values (p_bot,p_message,p_participant)
    on conflict do nothing;
  if found then return room; end if;
  return null;
end $$;

create function reserve_kaitlyn_reply(p_bot uuid, p_message text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  perform from live_sessions where kaitlyn_bot_id=p_bot for update;
  if kaitlyn_zoom_room(p_bot) is null then return false; end if;
  update kaitlyn_zoom_messages m set reserved_at=clock_timestamp()
    where m.bot_id=p_bot and m.message_id=p_message and m.reserved_at is null
      and not exists(select from kaitlyn_zoom_messages r where r.bot_id=p_bot
        and (r.reserved_at > now()-interval '10 seconds'
          or (r.participant=m.participant and r.reserved_at > now()-interval '120 seconds')));
  return found;
end $$;

revoke all on function kaitlyn_zoom_room(uuid), claim_kaitlyn_message(uuid,text,bigint),
  reserve_kaitlyn_reply(uuid,text) from public, anon, authenticated;
grant execute on function kaitlyn_zoom_room(uuid), claim_kaitlyn_message(uuid,text,bigint),
  reserve_kaitlyn_reply(uuid,text) to service_role;
