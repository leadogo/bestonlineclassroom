begin;
-- Manual rollback only, in a transaction. Refuse to orphan registrations.
do $$
begin
  if exists (select 1 from registrants r join events e on e.id = r.event_id where e.join_mode = 'zoom') then
    raise exception 'Archive live registrations before rollback';
  end if;
end $$;
drop function reserve_zoom_post(uuid, timestamptz);
drop function claim_live_zoom(uuid);
drop function register_live(jsonb);
drop function save_live_answer(text, text);
drop table live_registration_aliases;
drop table live_sessions;
delete from events where join_mode = 'zoom' and slug in ('ailg-l', 'kai-live', 'challenge');
drop index registrants_zoom_pending;
alter table registrants drop constraint zoom_registration_pair,
  drop column zoom_attempts, drop column zoom_retry_at, drop column zoom_join_url,
  drop column zoom_registrant_id, drop column sms_consent, drop column consent_text,
  drop column consent_version, drop column want;
alter table events drop column short_name, drop column full_title,
  drop column zoom_webinar_id, drop column join_mode;
do $$
begin
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name = '059_live_events.sql';
  end if;
end $$;
commit;
