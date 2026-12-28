set local lock_timeout = '3s';

-- A durable claim survives an ambiguous create timeout and emergency removal.
alter table live_sessions
  add column kaitlyn_claimed_at timestamptz,
  add column kaitlyn_checked_at timestamptz,
  add column kaitlyn_present boolean,
  add column kaitlyn_alerted boolean not null default false,
  add column kaitlyn_stopped boolean not null default false;

create table kaitlyn_zoom_posts (
  bot_id uuid references live_sessions(kaitlyn_bot_id),
  key text,
  message text not null,
  posted_at timestamptz,
  primary key (bot_id,key)
);
alter table kaitlyn_zoom_posts enable row level security;
revoke all on kaitlyn_zoom_posts from public, anon, authenticated, service_role;
grant select, insert, update(posted_at) on kaitlyn_zoom_posts to service_role;
