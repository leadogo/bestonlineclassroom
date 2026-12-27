#!/usr/bin/env bash
# Always create an isolated cluster. Never connect to an existing database.
set -euo pipefail
export PATH="$(pg_config --bindir):$PATH"
if ! command -v initdb >/dev/null; then
  for bin in /usr/lib/postgresql/*/bin; do
    if [[ -x "$bin/initdb" ]]; then export PATH="$bin:$PATH"; break; fi
  done
fi
dir=$(mktemp -d)
trap 'pg_ctl -D "$dir/pg" -m immediate stop >/dev/null || true; rm -rf "$dir"' EXIT
initdb -D "$dir/pg" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$dir/pg" -l "$dir/server.log" -o "-k $dir -c listen_addresses=''" start
sql() { psql -X -h "$dir" -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
sql <<'SQL'
create schema auth;
create table auth.users(id uuid primary key);
create role anon;
create role authenticated;
create role service_role bypassrls;
create table _migrations(name text primary key);
SQL
apply_migration() {
  sql -1 -f "supabase/migrations/$1" -c "insert into _migrations values ('$1')"
}
for file in supabase/migrations/0{0[1-9],[1-4][0-9],5[0-8]}_*.sql; do
  [[ $file == *.rollback.sql ]] || apply_migration "${file##*/}"
done
sql -c "insert into events(slug, title, end_url) values ('ailg-r','Recorded','')"
apply_links_and_consent() {
  apply_migration 061_live_links.sql
  apply_migration 062_live_consent.sql
}
for pass in apply reapply; do
  echo "$pass 059"
  apply_migration 059_live_events.sql
  sql -f supabase/tests/059_live_events.sql
  # Exercise both rollout orders. 061 and 062 need 059 but never the 060 seed.
  if [[ $pass == apply ]]; then apply_links_and_consent; fi
  echo "$pass 060"
  apply_migration 060_live_sessions.sql
  sql -f supabase/tests/060_live_sessions.sql
  if [[ $pass == reapply ]]; then apply_links_and_consent; fi
  sql -f supabase/tests/061_live_links.sql
  sql -f supabase/tests/062_live_consent.sql
  if [[ $pass == apply ]]; then
    sql -c "insert into registrants(event_id,session_date,token,first_name,source,consent_at)
      select id,'2027-01-05','abcdefghjkmn','Fixture','test',now() from events where slug='ailg-l'"
    if sql -f supabase/migrations/062_live_consent.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe consent rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive and clear live consent evidence' "$dir/guard"
    sql -c "delete from registrants where token='abcdefghjkmn' and source='test' and consent_at is not null"
    sql -f supabase/migrations/062_live_consent.rollback.sql
    sql -f supabase/tests/061_live_links.sql

    # Refuse 061 rollback while even one paid recording is still stored.
    sql -c "update live_sessions set recording_url='https://fixture.public.blob.vercel-storage.com/videos/guard.mp4'
      where event_id=(select id from events where slug='ailg-l') and session_date='2027-01-05'"
    if sql -f supabase/migrations/061_live_links.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe recording rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive and clear live recording URLs' "$dir/guard"
    sql <<'SQL'
do $$ begin
  assert (select count(*)=1 from live_sessions where recording_url='https://fixture.public.blob.vercel-storage.com/videos/guard.mp4');
  assert to_regclass('public.live_link_limits') is not null;
end $$;
update live_sessions set recording_url=null where recording_url='https://fixture.public.blob.vercel-storage.com/videos/guard.mp4';
SQL
    sql -f supabase/migrations/061_live_links.rollback.sql
    # A rollback with a live seat must fail without dropping the schedule.
    sql -c "insert into registrants(event_id,session_date,token,first_name,source)
      select id,'2027-01-05','abcdefghjkmn','Fixture','test' from events where slug='ailg-l'"
    if sql -f supabase/migrations/060_live_sessions.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive live registrations' "$dir/guard"
    sql -f supabase/tests/060_live_sessions.sql
    sql -c "delete from registrants where token='abcdefghjkmn' and source='test'"
    sql -f supabase/migrations/060_live_sessions.rollback.sql
    sql -f supabase/migrations/059_live_events.rollback.sql
    sql <<'SQL'
do $$ begin
  assert (select count(*) = 1 and min(slug) = 'ailg-r' from events);
  assert to_regclass('public.live_sessions') is null;
  assert not exists (select 1 from _migrations where name ~ '^(059|060|061|062)_');
end $$;
SQL
  fi
done
