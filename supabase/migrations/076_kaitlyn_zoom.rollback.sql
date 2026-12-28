begin;
set local lock_timeout = '3s';
lock table live_sessions, kaitlyn_zoom_posts in access exclusive mode;
do $$ begin
  if exists(select from live_sessions where kaitlyn_claimed_at is not null or kaitlyn_checked_at is not null or kaitlyn_stopped)
    or exists(select from kaitlyn_zoom_posts) then
    raise exception 'Reconcile bots and archive Zoom activity before rollback';
  end if;
end $$;
drop table kaitlyn_zoom_posts;
alter table live_sessions drop column kaitlyn_claimed_at, drop column kaitlyn_checked_at,
  drop column kaitlyn_present, drop column kaitlyn_alerted, drop column kaitlyn_stopped;
delete from _migrations where name='076_kaitlyn_zoom.sql';
commit;
