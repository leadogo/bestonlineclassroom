set local lock_timeout = '3s';
do $$
begin
  if exists(select from live_sessions where calendar_event_id is not null)
    or exists(select from ailgr_off_days) or exists(select from funnel_sync_lock where expires>now()) then
    raise exception 'Reconcile Live Events and off days before dropping sync data';
  end if;
end $$;
drop function sync_live_directory(uuid,jsonb,jsonb),funnel_snapshot(),claim_funnel_sync(uuid);
drop table funnel_sync_lock,ailgr_off_days;
alter table live_sessions drop column calendar_event_id;
delete from _migrations where name='084_funnel_calendar.sql';
