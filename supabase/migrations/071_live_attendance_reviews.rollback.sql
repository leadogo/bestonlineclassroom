begin;
set local lock_timeout = '3s';
lock table live_attendance_reviews in access exclusive mode;
do $$ begin
  if exists(select from live_attendance_reviews) then
    raise exception 'Archive and clear attendance reviews before rolling back 071';
  end if;
  if to_regclass('public._migrations') is not null then
    delete from public._migrations where name='071_live_attendance_reviews.sql';
  end if;
end $$;
drop function claim_live_attendance_review();
drop table live_attendance_reviews;
commit;
