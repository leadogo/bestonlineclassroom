set local lock_timeout = '3s';

-- One immutable Zoom transition per connection, regardless of delivery order.
-- No webhook body, name, phone, email or join URL is retained here.
create table live_attendance_events (
  id bigint generated always as identity primary key,
  event_id uuid not null,
  session_date date not null,
  foreign key (event_id, session_date) references live_sessions(event_id, session_date) on update cascade,
  registrant_id uuid references registrants(id) on delete set null,
  participant_key text not null,
  kind text not null check (kind in ('join','leave')),
  occurred_at timestamptz not null,
  event_ts bigint not null,
  received_at timestamptz not null default clock_timestamp(),
  unique (event_id, session_date, participant_key, kind, occurred_at, event_ts)
);
alter table live_attendance_events enable row level security;
revoke all on live_attendance_events from public, anon, authenticated;
grant select, insert on live_attendance_events to service_role;

-- Zoom sends the webinar ID and instance UUID but may omit occurrence_id.
-- Require exactly one scheduled window, also checking any supplied occurrence.
create function record_live_attendance(
  p_webinar text, p_occurrence text, p_key text, p_kind text, p_when timestamptz,
  p_event_ts bigint, p_zoom_id text, p_email text, p_name text, p_phone text
) returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  live live_sessions%rowtype;
  seat uuid;
  digits text := regexp_replace(p_phone, '[^0-9]', '', 'g');
begin
  begin
    select s.* into strict live from live_sessions s join events e on e.id = s.event_id
      where e.join_mode = 'zoom' and e.zoom_webinar_id = p_webinar
        and (p_occurrence is null or s.zoom_occurrence_id = p_occurrence)
        -- 067 can land after 068. Missing directory fields on the 060 seed
        -- behave like an On session with no verified Zoom override.
        and (to_jsonb(s)->>'status') is distinct from 'Vacation'
        and p_when between coalesce((to_jsonb(s)->>'zoom_starts_at')::timestamptz, s.starts_at) - interval '30 minutes'
                       and coalesce((to_jsonb(s)->>'zoom_ends_at')::timestamptz, s.ends_at) + interval '60 minutes';
  exception when no_data_found or too_many_rows then return;
  end;

  -- A shared link can identify a different seat from the attendee's email.
  -- Two different seats = unmatched. If the link owner's email disagrees
  -- with an unknown address, require independent name AND phone evidence.
  with candidates as (
    select r.id, r.source, r.blocked_at,
      r.zoom_registrant_id = p_zoom_id or lower(btrim(r.email)) = p_email as direct,
      p_email is null or lower(btrim(r.email)) = p_email as compatible,
      lower(btrim(r.first_name)) = p_name and digits ~ '^1?[0-9]{10}$'
        and regexp_replace(r.phone, '[^0-9]', '', 'g') in (right(digits,10), '1' || right(digits,10)) as fallback
    from registrants r where r.event_id = live.event_id and r.session_date = live.session_date
  ), identified as (
    select * from candidates where direct
  ), matches as (
    select * from identified where compatible and (select count(*) from identified) = 1
    union all
    select * from candidates where fallback and not exists(select from identified where compatible)
      and (select count(*) from identified) <= 1
  )
  select (array_agg(id))[1] into seat from matches
    having count(*) = 1 and bool_and(source <> 'test' and blocked_at is null);

  insert into live_attendance_events(event_id, session_date, registrant_id, participant_key, kind, occurred_at, event_ts)
    values(live.event_id, live.session_date, seat, p_key, p_kind, p_when, p_event_ts)
    on conflict (event_id, session_date, participant_key, kind, occurred_at, event_ts) do nothing;
end $$;
revoke all on function record_live_attendance(text,text,text,text,timestamptz,bigint,text,text,text,text) from public, anon, authenticated;
grant execute on function record_live_attendance(text,text,text,text,timestamptz,bigint,text,text,text,text) to service_role;
