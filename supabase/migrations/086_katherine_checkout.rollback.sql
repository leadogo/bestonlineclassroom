-- Archive the switch history and alert claims before rolling back a used deployment.
do $$
begin
  if exists(select from katherine_checkout_checks) or (select count(*) from katherine_target_history) > 1 then
    raise exception 'Reconcile and archive Katherine checkout changes and claims before rollback';
  end if;
end $$;
drop table katherine_checkout_checks, katherine_settings, katherine_target_history;
drop function log_katherine_target();
delete from _migrations where name='086_katherine_checkout.sql';
