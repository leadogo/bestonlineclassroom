-- Rollback for 058 (delete grant rows first if any exist: they would read as Whop sales without the column).
drop index if exists purchases_one_grant;
drop index if exists purchases_email;
alter table purchases drop constraint if exists purchases_source_check;
alter table purchases drop column if exists email;
alter table purchases drop column if exists granted_by;
alter table purchases drop column if exists source;
