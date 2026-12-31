-- MAR-125. booked_at is the time of signup, never the time of the appointment.
set local lock_timeout = '3s';
alter table bookings add column call_time timestamptz, add column call_end timestamptz, add column event_slug text;

-- AC has one pair of fields and one pending tag per email. Keep the latest booking
-- even after expiry so replaying an older batch cannot resurrect an old appointment.
create table booking_ac (
  email text primary key,
  booking_id bigint not null references bookings(id) on delete cascade,
  booked_at timestamptz not null,
  call_time timestamptz,
  call_end timestamptz,
  event_slug text,
  cancelled boolean not null,
  phase text not null default 'booked' check (phase in ('booked','done','remove')),
  due_at timestamptz default now(),
  lease_until timestamptz,
  revision bigint not null default 1
);
create index booking_ac_due on booking_ac(due_at) where due_at is not null;
alter table booking_ac enable row level security;
revoke all on booking_ac from public, anon, authenticated;
grant select,insert,update on booking_ac to service_role;

create function queue_booking_ac() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  cancelled_now boolean := lower(new.status) in ('cancelled','canceled');
  address text := nullif(lower(trim(new.email)), '');
begin
  if new.source <> 'iclosed' then return new; end if;
  if cancelled_now and tg_op='UPDATE' then address := coalesce(address,lower(trim(old.email))); end if;
  if address is null or (not cancelled_now and (new.call_time is null or new.event_slug is null)) then
    return new;
  end if;
  insert into booking_ac as job(email,booking_id,booked_at,call_time,call_end,event_slug,cancelled)
  values(address,new.id,new.booked_at,new.call_time,new.call_end,new.event_slug,cancelled_now)
  on conflict(email) do update set
    booking_id=new.id, booked_at=new.booked_at, call_time=new.call_time, call_end=new.call_end,
    event_slug=new.event_slug, cancelled=cancelled_now, phase='booked', due_at=now(), revision=job.revision+1
  where (new.booked_at,new.id) >= (job.booked_at,job.booking_id)
    and (new.id <> job.booking_id or (not job.cancelled and
      (cancelled_now or (new.call_time,new.call_end,new.event_slug) is distinct from
        (job.call_time,job.call_end,job.event_slug))));
  return new;
end $$;
create trigger booking_ac_change after insert or update on bookings
  for each row execute function queue_booking_ac();

create function claim_booking_ac() returns setof booking_ac
language sql security invoker set search_path=public,pg_temp as $$
  update booking_ac set lease_until=now()+interval '3 minutes'
  where email = (select email from booking_ac where due_at<=now() and (lease_until is null or lease_until<=now())
    order by cancelled desc, due_at limit 1 for update skip locked)
  returning *
$$;
revoke all on function queue_booking_ac(),claim_booking_ac() from public,anon,authenticated;
grant execute on function queue_booking_ac(),claim_booking_ac() to service_role;
