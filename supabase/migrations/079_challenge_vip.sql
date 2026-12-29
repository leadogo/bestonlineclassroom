-- MAR-92. Separate from webinar admission, kit purchases and all marketing triggers.
set local lock_timeout = '3s';

create table challenge_vip (
  payment_id text primary key check (payment_id ~ '^pay_[A-Za-z0-9_]{1,100}$'),
  token text unique default replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),
  rid uuid, day2_id uuid references registrants(id), event_id uuid references events(id),
  seat_date date, day2 date, starts_at timestamptz, meeting_id text, occurrence_id text,
  email text, buyer text, cents integer check (cents in (0,2997)),
  zoom_attempts integer not null default 0,
  zoom_id text, zoom_url text, refunded_at timestamptz, cancelled_at timestamptz,
  welcome text check (welcome in ('reserved','sent')),
  guide text check (guide in ('reserved','sent')),
  recordings text check (recordings in ('reserved','sent')),
  sale text check (sale in ('reserved','sent')),
  refund text check (refund in ('reserved','sent')),
  needs_refund text check (needs_refund in ('invalid_proof','invalid_amount','invalid_buyer','unknown_seat',
    'late_payment','duplicate','unavailable')),
  alert_reason text, alert_claimed_at timestamptz, alert_sent_at timestamptz,
  worker uuid, lease_until timestamptz, due_at timestamptz default now(),
  created_at timestamptz not null default now(),
  -- Unfulfillable receipts never own an entitlement or a Zoom registration.
  check (needs_refund is null or (token is null and day2_id is null and occurrence_id is null and zoom_url is null)),
  check (refunded_at is not null or needs_refund is not null or (token is not null and rid is not null and day2_id is not null and event_id is not null
    and seat_date is not null and day2=seat_date+1 and day2 is not null and starts_at is not null
    and meeting_id is not null and email is not null and cents is not null))
);
create index challenge_vip_due on challenge_vip(due_at) where due_at is not null;
create index challenge_vip_owner on challenge_vip(rid,seat_date) where refunded_at is null;
-- Zoom identifies a person by email within an occurrence. Never assign one
-- approval to two receipts that could then be independently refunded.
create unique index challenge_vip_registration on challenge_vip(meeting_id,starts_at,lower(email))
  where cancelled_at is null and needs_refund is null;
create unique index challenge_vip_seat on challenge_vip(day2_id) where refunded_at is null and needs_refund is null;
alter table challenge_vip enable row level security;
revoke all on challenge_vip from public, anon, authenticated, service_role;
grant select, insert, update on challenge_vip to service_role;

create function challenge_vip_seat(p_rid uuid, p_date date)
returns table(day2_id uuid, event_id uuid, day2 date, day2_start timestamptz, starts_at timestamptz, purchased boolean)
language sql security invoker set search_path=public,pg_temp as $$
  select b.id,p.event_id,b.session_date,p.day2_start,p.day2_end,
    exists(select from challenge_vip v where v.day2_id=b.id and v.refunded_at is null)
  from challenge_pair(p_date) p
  join registrants a on a.event_id=p.event_id and a.session_date=p.seat_date
  join registrants b on b.event_id=a.event_id and b.email=a.email and b.session_date=a.session_date+1
  where a.blocked_at is null and b.blocked_at is null and
    (a.site_registration_id=p_rid or exists(select from live_registration_aliases l
      where l.site_registration_id=p_rid and l.registrant_id=a.id))
$$;

-- ID-only refunds may precede the first delivery of the signed payment.
-- Keep only an irreversible digest for unmatched IDs. Still return false so
-- the existing kit router can process its own refunds normally.
create table challenge_vip_unmatched (digest bytea primary key);
alter table challenge_vip_unmatched enable row level security;
revoke all on challenge_vip_unmatched from public,anon,authenticated,service_role;
grant select,insert on challenge_vip_unmatched to service_role;

-- Serialize receipt creation and a simultaneous refund. Never revive a tombstone.
create function record_challenge_vip(p_payment text, p_purchase jsonb, p_known boolean)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare v challenge_vip%rowtype := jsonb_populate_record(null::challenge_vip,p_purchase);
begin
  perform pg_advisory_xact_lock(hashtextextended(p_payment,92));
  if p_purchase is null then
    update challenge_vip set refunded_at=now(), due_at=case when needs_refund is null then now() end
      where payment_id=p_payment and refunded_at is null;
    if found or exists(select from challenge_vip where payment_id=p_payment) then return true; end if;
    if not p_known then
      insert into challenge_vip_unmatched values(sha256(convert_to(p_payment,'UTF8'))) on conflict do nothing;
      return false;
    end if;
    insert into challenge_vip(payment_id,refunded_at,due_at) values(p_payment,now(),null);
  else
    if exists(select from challenge_vip_unmatched where digest=sha256(convert_to(p_payment,'UTF8'))) then
      insert into challenge_vip(payment_id,refunded_at,due_at) values(p_payment,now(),null) on conflict do nothing;
      return true;
    end if;
    if exists(select from challenge_vip where payment_id=p_payment) then return true; end if;
    if v.needs_refund is not null then
      insert into challenge_vip(payment_id,token,needs_refund) values(p_payment,null,v.needs_refund);
      return true;
    end if;
    -- The payment lock does not serialize two different payments. Let the
    -- seat and normalized email indexes atomically pick the entitlement.
    insert into challenge_vip(payment_id,rid,day2_id,event_id,seat_date,day2,starts_at,
      meeting_id,occurrence_id,email,buyer,cents)
      values(p_payment,v.rid,v.day2_id,v.event_id,v.seat_date,v.day2,v.starts_at,
        v.meeting_id,v.occurrence_id,lower(v.email),v.buyer,v.cents)
      on conflict do nothing;
    if not found then
      insert into challenge_vip(payment_id,token,needs_refund) values(p_payment,null,'duplicate');
    end if;
  end if;
  return true;
end $$;
revoke all on function challenge_vip_seat(uuid,date), record_challenge_vip(text,jsonb,boolean) from public,anon,authenticated;
grant execute on function challenge_vip_seat(uuid,date), record_challenge_vip(text,jsonb,boolean) to service_role;

-- The private meeting runs alongside the webinar. Its host bot and replies
-- must never share the webinar's identity, approval URL, or public desk posts.
create table challenge_vip_rooms (
  occurrence_id text primary key, meeting_id text not null, event_id uuid not null, day2 date not null,
  starts_at timestamptz not null, claimed_at timestamptz, alert_claimed_at timestamptz, kaitlyn_bot_id uuid unique,
  stopped boolean not null default false,
  foreign key(event_id,day2) references live_sessions(event_id,session_date)
);
create function open_vip_room() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if new.refunded_at is null and new.occurrence_id is not null then
    insert into challenge_vip_rooms(occurrence_id,meeting_id,event_id,day2,starts_at)
      values(new.occurrence_id,new.meeting_id,new.event_id,new.day2,new.starts_at)
      on conflict(occurrence_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function open_vip_room() from public,anon,authenticated;
grant execute on function open_vip_room() to service_role;
create trigger open_vip_room after insert or update of occurrence_id on challenge_vip for each row execute function open_vip_room();

create table vip_zoom_messages (like kaitlyn_zoom_messages including all,
  foreign key(bot_id) references challenge_vip_rooms(kaitlyn_bot_id));
create table vip_zoom_posts (like kaitlyn_zoom_posts including all,
  foreign key(bot_id) references challenge_vip_rooms(kaitlyn_bot_id));
alter table challenge_vip_rooms enable row level security;
alter table vip_zoom_messages enable row level security;
alter table vip_zoom_posts enable row level security;
revoke all on challenge_vip_rooms,vip_zoom_messages,vip_zoom_posts from public,anon,authenticated,service_role;
grant select,insert,update on challenge_vip_rooms to service_role;
grant select,insert,update(reserved_at,desk_retry) on vip_zoom_messages to service_role;
grant select,insert,update(posted_at) on vip_zoom_posts to service_role;

create function vip_zoom_room(p_bot uuid) returns text
language sql security invoker set search_path=public,pg_temp as $$
  select 'challenge-vip'::text from challenge_vip_rooms r
    join live_sessions s on s.event_id=r.event_id and s.session_date=r.day2
    where r.kaitlyn_bot_id=p_bot and not r.stopped and not s.kaitlyn_stopped and s.status<>'Vacation'
      and now() >= r.starts_at - interval '10 minutes' and now() < r.starts_at + interval '30 minutes'
      and exists(select from challenge_vip v where v.occurrence_id=r.occurrence_id and v.refunded_at is null)
$$;

-- Use the same locked intake and reply limits as 077/078, on isolated tables.
do $$
declare signature text; definition text;
begin
  foreach signature in array array['claim_kaitlyn_message(uuid,text,bigint)','reserve_kaitlyn_reply(uuid,text)'] loop
    definition := pg_get_functiondef(('public.'||signature)::regprocedure);
    if position('SECURITY DEFINER' in definition)>0 or position('from live_sessions' in definition)=0
      or position('kaitlyn_zoom_room' in definition)=0 or position('kaitlyn_zoom_messages' in definition)=0 then
      raise exception 'Unexpected public.% definition', signature;
    end if;
    definition := replace(definition,'CREATE OR REPLACE FUNCTION public.','CREATE FUNCTION public.vip_');
    definition := replace(definition,'from live_sessions','from challenge_vip_rooms');
    execute replace(definition,'kaitlyn_zoom_','vip_zoom_');
  end loop;
end $$;
revoke all on function vip_zoom_room(uuid), vip_claim_kaitlyn_message(uuid,text,bigint),
  vip_reserve_kaitlyn_reply(uuid,text) from public,anon,authenticated;
grant execute on function vip_zoom_room(uuid), vip_claim_kaitlyn_message(uuid,text,bigint),
  vip_reserve_kaitlyn_reply(uuid,text) to service_role;
