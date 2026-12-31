-- Main owns the singleton. The site can only read it.
create table katherine_settings (
  key text primary key check (key = 'katherine_buy_target'),
  target text not null check (length(target) between 1 and 2048)
);
create table katherine_target_history (
  changed_at timestamptz not null default clock_timestamp(),
  changed_by text not null default current_user,
  old_target text,
  new_target text
);

create function log_katherine_target() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  insert into katherine_target_history(old_target, new_target) values (old.target, new.target);
  return null;
end $$;
revoke all on function log_katherine_target() from public, anon, authenticated;
create trigger katherine_target_change after insert or update or delete on katherine_settings
  for each row execute function log_katherine_target();

insert into katherine_settings(key, target)
values ('katherine_buy_target', 'https://thefuturerealestateagent.com/katherine/checkout');

-- Live keys use live_sessions' event_id and session_date. The one-off
-- production proof has a separate key and cannot consume a real slot.
create table katherine_checkout_checks (
  session_key text not null,
  slot text not null check (slot in ('T-60','T-5','TEST')),
  claimed_at timestamptz not null default now(),
  failure text,
  posted_at timestamptz,
  primary key (session_key, slot)
);
alter table katherine_settings enable row level security;
alter table katherine_target_history enable row level security;
alter table katherine_checkout_checks enable row level security;
revoke all on katherine_settings, katherine_target_history, katherine_checkout_checks from public, anon, authenticated, service_role;
grant select on katherine_settings to service_role;
grant select, insert, update on katherine_checkout_checks to service_role;
