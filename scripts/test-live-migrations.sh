#!/usr/bin/env bash
# Only the job's disposable service or a private local cluster. Never use an app DSN.
set -euo pipefail
unset PGHOSTADDR PGSERVICE
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  [[ ${CI_POSTGRES_PORT:-} =~ ^[0-9]+$ ]] || { echo "Missing test service port" >&2; exit 1; }
  sql() { psql -X -h 127.0.0.1 -p "$CI_POSTGRES_PORT" -U postgres -d classroom_ci -v ON_ERROR_STOP=1 -q "$@"; }
else
  export PATH="$(pg_config --bindir):$PATH"
  if ! command -v initdb >/dev/null; then
    for bin in /usr/lib/postgresql/*/bin; do
      if [[ -x "$bin/initdb" ]]; then export PATH="$bin:$PATH"; break; fi
    done
  fi
  initdb -D "$dir/pg" -A trust --no-locale -E UTF8 >/dev/null
  pg_ctl -D "$dir/pg" -l "$dir/server.log" -o "-k $dir -c listen_addresses=''" start
  trap 'pg_ctl -D "$dir/pg" -m immediate stop >/dev/null || true; rm -rf "$dir"' EXIT
  sql() { psql -X -h "$dir" -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
fi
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
  apply_migration 063_live_receipt_calendar.sql
  register_063=$(sql -Atc "select pg_get_functiondef('register_live(jsonb)'::regprocedure)")
  apply_migration 064_live_signup_start.sql
  apply_migration 065_live_pitch.sql
}
for pass in apply reapply; do
  echo "$pass 059"
  apply_migration 059_live_events.sql
  sql -f supabase/tests/059_live_events.sql
  # Exercise both rollout orders. 061 through 065 need 059 but never the 060 seed.
  if [[ $pass == apply ]]; then apply_links_and_consent; fi
  echo "$pass 060"
  apply_migration 060_live_sessions.sql
  sql -f supabase/tests/060_live_sessions.sql
  if [[ $pass == reapply ]]; then apply_links_and_consent; fi
  apply_migration 066_live_reseat.sql
  sql -f supabase/tests/066_live_reseat.sql
  apply_migration 067_live_directory.sql
  sql -f supabase/tests/067_live_directory.sql
  sql -f supabase/tests/066_live_reseat.sql
  if [[ $pass == apply ]]; then
    sql -c "update live_sessions set directory='{}' where session_date='2027-01-05'"
    if sql -f supabase/migrations/067_live_directory.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe directory rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive and reconcile' "$dir/guard"
    sql -c "update live_sessions set directory=null"
    sql -f supabase/migrations/067_live_directory.rollback.sql
    [[ $(sql -Atc "select to_regprocedure('sync_live_directory(jsonb,jsonb)') is null and not exists(select from _migrations where name like '067_%')") == t ]]
  fi
  if [[ $pass == apply ]]; then
    sql -f supabase/migrations/066_live_reseat.rollback.sql
    [[ $(sql -Atc "select to_regprocedure('reseat_live_link(text,text)') is null and not exists(select from _migrations where name like '066_%')") == t ]]
  fi
  sql -f supabase/tests/061_live_links.sql
  sql -f supabase/tests/062_live_consent.sql
  sql -f supabase/tests/063_live_receipt_calendar.sql
  sql -f supabase/tests/064_live_signup_start.sql
  apply_migration 068_live_attendance.sql
  sql -f supabase/tests/068_live_attendance.sql
  if [[ $pass == apply ]]; then
    sql -c "select record_live_attendance('86531146094',null,'guard','join','2027-01-06 00:02:00Z',1000,null,null)"
    if sql -f supabase/migrations/068_live_attendance.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe attendance rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive and clear attendance events' "$dir/guard"
    sql -c "delete from live_attendance_events where participant_key='guard'"
    sql -f supabase/migrations/068_live_attendance.rollback.sql
    [[ $(sql -Atc "select to_regclass('live_attendance_events') is null and not exists(select from _migrations where name like '068_%')") == t ]]
  fi
  [[ $(sql -Atc "select count(pitch_at_seconds) from events") == 0 ]]
  if [[ $pass == apply ]]; then
    sql -c "update events set pitch_at_seconds=900 where slug='ailg-l'"
    if sql -f supabase/migrations/065_live_pitch.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe pitch rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive and clear pitch times' "$dir/guard"
    sql -c "update events set pitch_at_seconds=null where slug='ailg-l'"
    sql -f supabase/migrations/065_live_pitch.rollback.sql
    sql -f supabase/migrations/064_live_signup_start.rollback.sql
    [[ $(sql -Atc "select pg_get_functiondef('register_live(jsonb)'::regprocedure)") == "$register_063" ]]
    sql -c "insert into registrants(event_id,session_date,token,first_name,source,consent_at,consent_received_at)
      select id,'2027-01-05','abcdefghjkmn','Fixture','test',now(),now() from events where slug='ailg-l'"
    if sql -f supabase/migrations/063_live_receipt_calendar.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe receipt rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive and clear live consent receipt times' "$dir/guard"
    sql -c "update registrants set consent_received_at=null where token='abcdefghjkmn' and source='test'"
    sql -f supabase/migrations/063_live_receipt_calendar.rollback.sql
    if sql -f supabase/migrations/062_live_consent.rollback.sql 2>"$dir/guard"; then
      echo "Unsafe consent rollback succeeded" >&2
      exit 1
    fi
    grep -q 'Archive and clear live consent evidence' "$dir/guard"
    sql -c "delete from registrants where token='abcdefghjkmn' and source='test' and consent_at is not null"
    sql -f supabase/tests/062_live_consent.sql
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
  assert not exists (select 1 from _migrations where name ~ '^(059|060|061|062|063|064|065)_');
end $$;
SQL
  fi
done

# Exercise the review against 067 (directory) and 068 (feed).
apply_migration 071_live_attendance_reviews.sql
sql -f supabase/tests/071_live_attendance_reviews.sql
sql -c "insert into live_attendance_reviews(event_id,session_date,attempts,next_attempt_at)
  select id,'2027-01-05',1,now() from events where slug='ailg-l'"
if sql -f supabase/migrations/071_live_attendance_reviews.rollback.sql 2>"$dir/guard"; then
  echo "Unsafe attendance review rollback succeeded" >&2
  exit 1
fi
grep -q 'Archive and clear attendance reviews' "$dir/guard"
sql -c "delete from live_attendance_reviews"
sql -f supabase/migrations/071_live_attendance_reviews.rollback.sql
[[ $(sql -Atc "select to_regclass('live_attendance_reviews') is null and not exists(select from _migrations where name like '071_%')") == t ]]
apply_migration 071_live_attendance_reviews.sql
sql -f supabase/tests/071_live_attendance_reviews.sql

# Check the installed re-seat implementation as well as the original wall.
wall_definitions() {
  sql -Atc "select pg_get_functiondef(oid) from pg_proc where proname in
    ('client_wall_hit','registrants_client_wall','client_wall_apply','reseat_live_link') order by proname"
}
before_wall=$(wall_definitions)
apply_migration 070_live_client_wall.sql
sql -f supabase/tests/070_live_client_wall.sql
sql -c "insert into live_test_phones values ('+12025550100')"
if sql -f supabase/migrations/070_live_client_wall.rollback.sql 2>"$dir/guard"; then
  echo "Unsafe test phone rollback succeeded" >&2
  exit 1
fi
grep -q 'Archive and clear LIVE_TEST_PHONES' "$dir/guard"
sql -c "delete from live_test_phones; insert into client_wall(client_id,phones) values ('guard',array['2025550101']);
  insert into registrants(event_id,session_date,token,first_name,phone)
  select id,'2027-01-05','guard-wall','Fixture','2025550101' from events where slug='ailg-l'"
if sql -f supabase/migrations/070_live_client_wall.rollback.sql 2>"$dir/guard"; then
  echo "Unsafe live client rollback succeeded" >&2
  exit 1
fi
grep -q 'Reconcile unblocked Zoom clients' "$dir/guard"
sql -c "delete from registrants where token='guard-wall'; delete from client_wall where client_id='guard'"
sql -f supabase/migrations/070_live_client_wall.rollback.sql
[[ $(wall_definitions) == "$before_wall" ]]
[[ $(sql -Atc "select to_regclass('live_test_phones') is null and not exists(select from _migrations where name like '070_%')") == t ]]
apply_migration 070_live_client_wall.sql
sql -f supabase/tests/070_live_client_wall.sql

# Exercise the actual rollout order (070 is already installed). Two independent
# connections race for the same seat while the winning transaction stays open.
apply_migration 069_live_control.sql
sql -f supabase/tests/069_live_control.sql
sql -c "insert into auth.users values (gen_random_uuid()),(gen_random_uuid());
  insert into team_members(id,email,display_name) select id,id||'@example.invalid','Desk' from auth.users;
  update live_sessions set zoom_starts_at=now(),zoom_ends_at=now()+interval '1 hour' where session_date='2027-01-05';
  insert into registrants(event_id,session_date,token,first_name,email,phone,sms_consent)
    select id,'2027-01-05','race','Race','race@example.invalid','4035550111',true from events where slug='ailg-l';
  insert into live_attendance_events(event_id,session_date,registrant_id,participant_key,kind,occurred_at,event_ts)
    select event_id,session_date,id,'race','join',now(),1 from registrants where token='race'"
race() {
  sql -Atc "begin; select claim_live_send(event_id,session_date,(select id from team_members order by id limit 1 offset $1),
    'booking','zoom',array[id],$2) is not null from registrants where token='race'; select pg_sleep(0.2); commit;"
}
for retry in false true; do
  if [[ $retry == true ]]; then sql -c "update live_control_results set result='error'"; fi
  race 0 "$retry" >"$dir/a" & first=$!
  race 1 "$retry" >"$dir/b" & second=$!
  wait "$first"
  wait "$second"
  [[ $(cat "$dir/a" "$dir/b" | sort | tr -d '\n') == ft ]]
done
if sql -f supabase/migrations/069_live_control.rollback.sql 2>"$dir/guard"; then
  echo "Unsafe control rollback succeeded" >&2
  exit 1
fi
grep -q 'Archive and clear control history' "$dir/guard"
sql -c "delete from live_control_presses; delete from live_attendance_events where participant_key='race';
  delete from registrants where token='race'; delete from auth.users;
  update live_sessions set zoom_starts_at=null,zoom_ends_at=null where session_date='2027-01-05'"
sql -f supabase/migrations/069_live_control.rollback.sql
[[ $(sql -Atc "select to_regclass('live_control_presses') is null and not exists(select from _migrations where name like '069_%')") == t ]]
apply_migration 069_live_control.sql
sql -f supabase/tests/069_live_control.sql

# 072 adds service-only functions. Neither apply nor rollback edits the AILG originals.
live_definitions() {
  sql -Atc "select pg_get_functiondef(oid), proacl from pg_proc where proname in
    ('register_live','live_link','claim_live_zoom','save_live_answer','reseat_live_link') order by proname"
}
before_kai=$(live_definitions)
apply_migration 072_kai_live.sql
sql -f supabase/tests/072_kai_live.sql
[[ $(live_definitions) == "$before_kai" ]]
sql -f supabase/migrations/072_kai_live.rollback.sql
[[ $(live_definitions) == "$before_kai" ]]
[[ $(sql -Atc "select to_regprocedure('kai_register_live(jsonb)') is null and not exists(select from _migrations where name like '072_%')") == t ]]
apply_migration 072_kai_live.sql
sql -f supabase/tests/072_kai_live.sql

# MAR-85 keeps 069 intact. Run its original test again with the KAI RPC installed.
apply_migration 074_kai_control.sql
sql -f supabase/tests/074_kai_control.sql
sql -f supabase/migrations/074_kai_control.rollback.sql
[[ $(sql -Atc "select to_regproc('kai_claim_live_send') is null and not exists(select from _migrations where name like '074_%')") == t ]]
apply_migration 074_kai_control.sql
sql -f supabase/tests/069_live_control.sql
sql -f supabase/tests/074_kai_control.sql

# Concurrent confirmations can claim only one chat and one individual pitch per seat.
sql -c "insert into auth.users values (gen_random_uuid()),(gen_random_uuid());
  insert into team_members(id,email,display_name) select id,id||'@example.invalid','Desk' from auth.users;
  update live_sessions set zoom_starts_at=now(), zoom_ends_at=now()+interval '1 hour', kaitlyn_bot_id=gen_random_uuid()
    where session_date='2027-01-06' and event_id=(select id from events where slug='kai-live');
  insert into registrants(event_id,session_date,token,first_name,email,phone,sms_consent)
    select id,'2027-01-06','kai-race','Race','race@example.invalid','4035550111',true from events where slug='kai-live';
  select record_live_attendance('81730470332','1799280000000','kai-race','join',now(),1,null,'race@example.invalid')"
kai_race() {
  sql -Atc "begin; select kai_claim_live_send(event_id,session_date,(select id from team_members order by id limit 1 offset $1),
    'booking','zoom',array[r.id],false,1,$2,kaitlyn_bot_id) is not null
    from registrants r join live_sessions using(event_id,session_date) where token='kai-race'; select pg_sleep(0.2); commit;"
}
for chat_only in true false; do
  kai_race 0 "$chat_only" >"$dir/a" & first=$!
  kai_race 1 "$chat_only" >"$dir/b" & second=$!
  wait "$first"
  wait "$second"
  [[ $(cat "$dir/a" "$dir/b" | sort | tr -d '\n') == ft ]]
done

# Challenge registration and links are independent of the two single-day events.
for pass in apply reapply; do
  apply_migration 075_challenge_live.sql
  sql -f supabase/tests/075_challenge_live.sql
  [[ $(live_definitions) == "$before_kai" ]]
  if [[ $pass == apply ]]; then
    sql -f supabase/migrations/075_challenge_live.rollback.sql
    [[ $(sql -Atc "select to_regprocedure('challenge_pair(date)') is null and not exists(select from _migrations where name like '075_%')") == t ]]
  fi
done

apply_migration 076_kaitlyn_zoom.sql
sql -f supabase/migrations/076_kaitlyn_zoom.rollback.sql
apply_migration 076_kaitlyn_zoom.sql
zoom_claim() {
  sql -Atc "update live_sessions set kaitlyn_claimed_at=now() where session_date='2027-01-05'
    and event_id=(select id from events where slug='ailg-l') and kaitlyn_claimed_at is null returning 1"
}
zoom_claim >"$dir/a" & first=$!
zoom_claim >"$dir/b" & second=$!
wait "$first"
wait "$second"
[[ $(cat "$dir/a" "$dir/b") == 1 ]]
if sql -f supabase/migrations/076_kaitlyn_zoom.rollback.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Reconcile bots' "$dir/guard"

apply_migration 077_kaitlyn_chat.sql
sql -f supabase/migrations/077_kaitlyn_chat.rollback.sql
apply_migration 077_kaitlyn_chat.sql
bot=$(sql -Atc "update live_sessions set kaitlyn_bot_id=gen_random_uuid(), zoom_starts_at=now(), zoom_ends_at=now()+interval '1 hour'
  where session_date='2027-01-05' and event_id=(select id from events where slug='ailg-l') returning kaitlyn_bot_id")
[[ $(sql -Atc "select has_function_privilege('anon','claim_kaitlyn_message(uuid,text,bigint)','execute')") == f ]]
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','a',1)") == ailg-l ]]
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','a',1) is null") == t ]]
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','b',2)") == ailg-l ]]
sql -Atc "select reserve_kaitlyn_reply('$bot','a')" >"$dir/a" & first=$!
sql -Atc "select reserve_kaitlyn_reply('$bot','b')" >"$dir/b" & second=$!
wait "$first"
wait "$second"
[[ $(cat "$dir/a" "$dir/b" | sort | tr -d '\n') == ft ]]
sql -c "update kaitlyn_zoom_messages set reserved_at=now()-interval '15 seconds' where bot_id='$bot' and reserved_at is not null"
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','c',participant) from kaitlyn_zoom_messages where reserved_at is not null") == ailg-l ]]
[[ $(sql -Atc "select reserve_kaitlyn_reply('$bot','c')") == f ]]
sql -c "update live_sessions set kaitlyn_stopped=true where kaitlyn_bot_id='$bot'"
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','d',3) is null") == t ]]
[[ $(sql -Atc "select reserve_kaitlyn_reply('$bot',message_id) from kaitlyn_zoom_messages where participant<> (select participant from kaitlyn_zoom_messages where reserved_at is not null)") == f ]]
if sql -f supabase/migrations/077_kaitlyn_chat.rollback.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Archive Zoom message' "$dir/guard"

# 078 counts new intake before classification, independently of reply reservations in 077.
claim_definition() {
  sql -Atc "select pg_get_functiondef(oid),proacl from pg_proc where proname='claim_kaitlyn_message'"
}
before_intake=$(claim_definition)
apply_migration 078_kaitlyn_intake.sql
sql -f supabase/migrations/078_kaitlyn_intake.rollback.sql
[[ $(claim_definition) == "$before_intake" ]]
apply_migration 078_kaitlyn_intake.sql
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','stopped',1) is null") == t ]]
sql -c "update live_sessions set kaitlyn_stopped=false where kaitlyn_bot_id='$bot'"
[[ $(sql -Atc "select count(*) from kaitlyn_zoom_messages where bot_id='$bot' and created_at is null") == 3 ]]
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','a',1) is null") == t ]]
[[ $(sql -Atc "select count(claim_kaitlyn_message('$bot','first-'||i,1)) from generate_series(1,4) i") == 4 ]]
intake_race() {
  sql -Atc "begin; select claim_kaitlyn_message('$bot','$1',$2) is not null; select pg_sleep(0.1); commit"
}
# Two contenders for the last participant slot, then two for the last bot slot.
for phase in person room; do
  participant=1
  if [[ $phase == room ]]; then
    [[ $(sql -Atc "select count(claim_kaitlyn_message('$bot','other-'||i,i)) from generate_series(2,55) i") == 54 ]]
    participant=56
  fi
  intake_race "$phase-a" "$participant" >"$dir/a" & first=$!
  intake_race "$phase-b" "$participant" >"$dir/b" & second=$!
  wait "$first"
  wait "$second"
  [[ $(cat "$dir/a" "$dir/b" | sort | tr -d '\n') == ft ]]
done
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','over',57) is null") == t ]]
sql -c "update kaitlyn_zoom_messages set desk_retry=true where bot_id='$bot' and message_id='first-1'"
if sql -f supabase/migrations/078_kaitlyn_intake.rollback.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Reconcile pending' "$dir/guard"
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','first-1',1)") == desk:ailg-l ]]
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','first-1',1) is null") == t ]]
[[ $(sql -Atc "select count(created_at) from kaitlyn_zoom_messages where bot_id='$bot'") == 60 ]]
sql -c "update kaitlyn_zoom_messages set created_at=now()-interval '61 seconds' where bot_id='$bot' and message_id='first-1'"
[[ $(sql -Atc "select claim_kaitlyn_message('$bot','next',1)") == ailg-l ]]

# MAR-95. Compare all three installed definitions and grants after rollback.
registration_definitions() {
  sql -Atc "select pg_get_functiondef(oid), proacl from pg_proc where pronamespace='public'::regnamespace
    and proname in ('register_live','kai_register_live','challenge_register_live') order by proname"
}
before_consent=$(registration_definitions)
apply_migration 080_challenge_consent.sql
sql -f supabase/tests/080_challenge_consent.sql
sql -f supabase/migrations/080_challenge_consent.rollback.sql
[[ $(registration_definitions) == "$before_consent" ]]
apply_migration 080_challenge_consent.sql
sql -f supabase/tests/080_challenge_consent.sql
sql -f supabase/tests/062_live_consent.sql
sql -f supabase/tests/063_live_receipt_calendar.sql

sql -1 -f supabase/migrations/079_challenge_vip.sql
sql -1 -f supabase/migrations/079_challenge_vip.rollback.sql
apply_migration 079_challenge_vip.sql
sql -f supabase/tests/079_challenge_vip.sql

vip_seat_definition() {
  sql -Atc "select pg_get_functiondef(oid),proacl from pg_proc where oid='public.challenge_vip_seat(uuid,date)'::regprocedure"
}
session_windows() {
  sql -Atc "select event_id,session_date,starts_at,ends_at,zoom_starts_at,zoom_ends_at from live_sessions order by 1,2"
}
# Exercise 060 seed rows alongside both possible pre-081 Zoom snapshots.
sql -c "update live_sessions s set session='d2',zoom_starts_at=starts_at,
  zoom_ends_at=observed, directory=jsonb_build_object('zoom_ends_at',observed)
  from (select event_id,session_date,starts_at+duration observed from live_sessions
    join (values (date '2027-03-23',interval '120 minutes'),(date '2027-11-16',interval '90 minutes')) v(day,duration)
    on session_date=day where event_id=(select id from events where slug='challenge')) snapshot
  where (s.event_id,s.session_date)=(snapshot.event_id,snapshot.session_date)"
before_windows=$(session_windows)
before_vip_time=$(vip_seat_definition)
apply_migration 081_challenge_vip_time.sql
sql -f supabase/tests/081_challenge_vip_time.sql
sql -1 -f supabase/migrations/081_challenge_vip_time.rollback.sql
[[ $(vip_seat_definition) == "$before_vip_time" ]]
[[ $(session_windows) == "$before_windows" ]]
apply_migration 081_challenge_vip_time.sql
sql -f supabase/tests/081_challenge_vip_time.sql

sql -c "select record_challenge_vip('pay_rollback','{\"needs_refund\":\"invalid_amount\"}',false)"
if sql -1 -f supabase/migrations/079_challenge_vip.rollback.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Reconcile VIP payments' "$dir/guard"

# 082 adds only the missing key. Compare every event's tags across rollback.
event_tags() {
  sql -Atc "select slug,tags from events order by slug"
}
sql -c "update events set tags=tags||'{\"fixture\":\"preserve\"}'::jsonb where slug='ailg-l'"
before_tags=$(event_tags)
# A pre-existing registration mapping must never be claimed, even if identical.
if sql -1 -c "update events set tags=tags||'{\"registered\":\"ailg-l_registered\"}'::jsonb where slug='ailg-l'" \
  -f supabase/migrations/082_ailg_live_registered.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Check the AILG Live event' "$dir/guard"
[[ $(event_tags) == "$before_tags" ]]
apply_migration 082_ailg_live_registered.sql
sql -f supabase/tests/082_ailg_live_registered.sql
sql -c "update events set tags=tags||'{\"registered\":\"later\"}'::jsonb where slug='ailg-l'"
if sql -1 -f supabase/migrations/082_ailg_live_registered.rollback.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Reconcile the AILG Live' "$dir/guard"
[[ $(sql -Atc "select tags->>'registered' from events where slug='ailg-l'") == later ]]
sql -c "update events set tags=tags||'{\"registered\":\"ailg-l_registered\"}'::jsonb where slug='ailg-l'"
sql -1 -f supabase/migrations/082_ailg_live_registered.rollback.sql
[[ $(event_tags) == "$before_tags" ]]
apply_migration 082_ailg_live_registered.sql
sql -f supabase/tests/082_ailg_live_registered.sql

# MAR-109. The 081 fixture includes two existing directory labels. Check exact
# rollback, including those labels, unrelated tags and every other funnel.
challenge_state() {
  sql -Atc "select slug,tags from events order by slug;
    select event_id,session_date,session,directory from live_sessions order by 1,2"
}
sql -c "update events set tags=tags || '{\"other\":\"keep\"}'::jsonb where slug='challenge'"
before_labels=$(challenge_state)
before_083_windows=$(session_windows)
if sql -1 -c "update events set tags=tags||'{\"registered\":\"challenge_registered\"}'::jsonb where slug='challenge'" \
  -f supabase/migrations/083_challenge_labels.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Check the Challenge event' "$dir/guard"
if sql -1 -c "update live_sessions set session='d1' where session_date='2027-01-11' and event_id=(select id from events where slug='challenge')" \
  -f supabase/migrations/083_challenge_labels.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Reconcile manual Challenge labels' "$dir/guard"
[[ $(challenge_state) == "$before_labels" ]]
apply_migration 083_challenge_labels.sql
sql -f supabase/tests/083_challenge_labels.sql
[[ $(session_windows) == "$before_083_windows" ]]
if sql -1 -c "update events set tags=tags||'{\"registered\":\"later\"}'::jsonb where slug='challenge'" \
  -f supabase/migrations/083_challenge_labels.rollback.sql 2>"$dir/guard"; then exit 1; fi
grep -q 'Reconcile the Challenge registered mapping' "$dir/guard"
sql -1 -f supabase/migrations/083_challenge_labels.rollback.sql
[[ $(challenge_state) == "$before_labels" ]]
# Recreate the audited starting state with all 44 labels missing.
sql -c "update live_sessions set session=null,directory=null where event_id=(select id from events where slug='challenge')"
apply_migration 083_challenge_labels.sql
sql -f supabase/tests/083_challenge_labels.sql
[[ $(session_windows) == "$before_083_windows" ]]

apply_migration 084_funnel_calendar.sql
sql -f supabase/tests/084_funnel_calendar.sql
sql -1 -f supabase/migrations/084_funnel_calendar.rollback.sql
apply_migration 084_funnel_calendar.sql
sql -f supabase/tests/084_funnel_calendar.sql

apply_migration 085_booking_ac.sql
sql -f supabase/tests/085_booking_ac.sql
sql -1 -f supabase/migrations/085_booking_ac.rollback.sql
apply_migration 085_booking_ac.sql
sql -f supabase/tests/085_booking_ac.sql

apply_migration 086_katherine_checkout.sql
sql -f supabase/tests/086_katherine_checkout.sql
sql -1 -f supabase/migrations/086_katherine_checkout.rollback.sql
apply_migration 086_katherine_checkout.sql
sql -f supabase/tests/086_katherine_checkout.sql

apply_migration 087_silent_registration.sql
sql -f supabase/087_recording_identity.sql
sql -f supabase/tests/087_silent_registration.sql
sql -1 -f supabase/migrations/087_silent_registration.rollback.sql
apply_migration 087_silent_registration.sql
sql -f supabase/087_recording_identity.sql
sql -f supabase/tests/087_silent_registration.sql

# Exercise the actual network key and PostgreSQL limiter together, on loopback.
buckets=$(node --no-warnings --input-type=module <<'JS'
import { invitationBucket } from "./src/lib/invitation-bucket.ts";
const now = new Date("2027-01-01");
console.log(Array.from({ length: 1000 }, (_, i) =>
  invitationBucket("2001:db8:0:4::" + i.toString(16), "isolated-fixture", now)).join(","));
JS
)
sql -v buckets="$buckets" <<'SQL'
begin;
create temp table guesses as
  select resolve_invitation(lpad(i::text,11,'0'),bucket) as result
  from unnest(string_to_array(:'buckets',',')) with ordinality as networks(bucket,i);
do $$
begin
  assert (select count(*) from guesses)=1000;
  assert (select count(*) from guesses where result ? 'throttled')=980;
  assert (select count(*) from invitation_attempts where bucket<>'global')=1;
end $$;
rollback;
SQL
