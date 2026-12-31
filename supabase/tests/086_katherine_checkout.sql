begin;
do $$
begin
  if has_table_privilege('anon','katherine_settings','select')
    or has_table_privilege('authenticated','katherine_checkout_checks','insert')
    or has_table_privilege('service_role','katherine_settings','update')
    or not has_table_privilege('service_role','katherine_settings','select') then
    raise exception 'Incorrect checkout permissions';
  end if;
  update katherine_settings set target='https://whop.com/checkout/plan_QjtHK0cjVcJfJ/';
  delete from katherine_settings;
  if (select count(*) from katherine_target_history) <> 3 or not exists (
    select from katherine_target_history where changed_by=current_user and changed_at is not null
      and old_target='https://thefuturerealestateagent.com/katherine/checkout'
      and new_target='https://whop.com/checkout/plan_QjtHK0cjVcJfJ/'
  ) then raise exception 'Missing switch history'; end if;
end $$;
set local role service_role;
insert into katherine_checkout_checks(session_key,slot) values ('a','T-60'),('a','T-5'),('b','T-5');
insert into katherine_checkout_checks(session_key,slot) values ('a','T-60') on conflict do nothing;
do $$ begin
  if (select count(*) from katherine_checkout_checks) <> 3 then raise exception 'Duplicate slot'; end if;
end $$;
rollback;
