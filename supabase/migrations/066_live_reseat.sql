set local lock_timeout = '3s';

-- An old private link can claim tonight's seat from the 15-minute reminder
-- until the exclusive end. Keep the original registration, consent and outcome
-- history on its date. The new seat is not a new opt-in.
create function reseat_live_link(p_token text, p_new_token text)
returns table (seat_id uuid, event_id uuid, session_date date, starts_at timestamptz,
               ends_at timestamptz, short_name text, destination text)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  original registrants%rowtype;
  tonight date;
  created_id uuid;
begin
  select r.* into original from live_link(p_token) l
    join registrants r on r.id = l.seat_id
    where l.ends_at <= now() and r.email is not null and r.blocked_at is null
    for update of r;
  if not found then return; end if;

  select s.session_date into tonight from live_sessions s
    where s.event_id = original.event_id and s.session_date > original.session_date
      and s.starts_at <= now() + interval '15 minutes' and s.ends_at > now()
    order by s.starts_at limit 1;
  if not found then return; end if;

  -- The new seat does not carry the phone, so the insert trigger alone
  -- cannot catch a phone-only block added after the original registration.
  if client_wall_hit(original.email, original.email_hash, original.phone) then return; end if;

  -- The unique event/date/email index also covers a concurrent sign-up or
  -- another old link. Never reset an existing lease, blocked seat or Zoom URL.
  insert into registrants(event_id, session_date, token, first_name, email, email_hash, source, moved_in_at)
    values(original.event_id, tonight, p_new_token, original.first_name, original.email, original.email_hash, original.source, now())
    on conflict do nothing returning id into created_id;
  -- The insert trigger can block a new seat. Only queue an allowed one.
  if created_id is not null then
    update registrants set zoom_retry_at = now() where id = created_id and blocked_at is null;
  end if;

  return query select l.* from registrants r
    cross join lateral live_link(r.token, true) l
    where r.event_id = original.event_id and r.session_date = tonight and r.email = original.email;
end $$;
revoke all on function reseat_live_link(text, text) from public, anon, authenticated;
grant execute on function reseat_live_link(text, text) to service_role;
