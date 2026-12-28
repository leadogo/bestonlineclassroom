set local lock_timeout = '3s';

-- Leave pre-078 receipts undated. A failed desk delivery must not refund an intake slot.
alter table kaitlyn_zoom_messages
  add column created_at timestamptz,
  add column desk_retry boolean not null default false;
alter table kaitlyn_zoom_messages alter column created_at set default clock_timestamp();
create index kaitlyn_zoom_intake on kaitlyn_zoom_messages(bot_id, created_at);
grant update(desk_retry) on kaitlyn_zoom_messages to service_role;

-- Preserve 077's signature, caller permissions and null response for ignored deliveries.
create or replace function claim_kaitlyn_message(p_bot uuid, p_message text, p_participant bigint) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  room text;
  cutoff timestamptz;
begin
  -- Serialize just this bot's count and insert, including concurrent webhook workers.
  perform from live_sessions where kaitlyn_bot_id=p_bot for update;
  room := kaitlyn_zoom_room(p_bot);
  if room is null then return null; end if;

  -- Retry only the outstanding Slack delivery, never classification or a public reply.
  update kaitlyn_zoom_messages set desk_retry=false
    where bot_id=p_bot and message_id=p_message and participant=p_participant
      and desk_retry and reserved_at is null;
  if found then return 'desk:' || room; end if;

  cutoff := clock_timestamp() - interval '60 seconds';
  if exists (
    select from kaitlyn_zoom_messages where bot_id=p_bot and created_at > cutoff
    having count(*) >= 60 or count(*) filter (where participant=p_participant) >= 5
  ) then return null; end if;

  insert into kaitlyn_zoom_messages(bot_id,message_id,participant) values (p_bot,p_message,p_participant)
    on conflict do nothing;
  if found then return room; end if;
  return null;
end $$;
