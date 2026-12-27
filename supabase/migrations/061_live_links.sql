set local lock_timeout = '3s';

-- A paid recording belongs to one occurrence and stays private to the kit delivery path.
alter table live_sessions add column recording_url text
  check (recording_url ~ '^https://[a-zA-Z0-9-]+[.]public[.]blob[.]vercel-storage[.]com/[^[:space:]]+[.]mp4$');

-- Pass codes in the RPC body, never in PostgREST URLs. A calendar lookup
-- needs the same occurrence but must never fetch the personal Zoom URL.
create function live_link(p_token text, p_zoom boolean default false)
returns table (seat_id uuid, event_id uuid, session_date date, starts_at timestamptz,
               ends_at timestamptz, short_name text, destination text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select r.id, r.event_id, r.session_date, s.starts_at, s.ends_at, e.short_name,
         case when p_zoom and s.ends_at > now() then r.zoom_join_url end
    from registrants r join events e on e.id = r.event_id
    join live_sessions s on s.event_id = r.event_id and s.session_date = r.session_date
    where r.token = p_token and r.blocked_at is null and e.slug = 'ailg-l' and e.join_mode = 'zoom'
$$;
revoke all on function live_link(text, boolean) from public, anon, authenticated;
grant execute on function live_link(text, boolean) to service_role;

-- Shared across server instances. Only keyed digests live here, even for misses.
create table live_link_limits (
  bucket text primary key,
  expires_at timestamptz not null,
  attempts integer not null
);
create index live_link_expiry on live_link_limits(expires_at);
alter table live_link_limits enable row level security;
revoke all on live_link_limits from public, anon, authenticated;
grant all on live_link_limits to service_role;

create function allow_live_recovery(p_network text, p_recipient text)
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
