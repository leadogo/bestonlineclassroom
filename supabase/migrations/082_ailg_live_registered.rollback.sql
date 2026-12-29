set local lock_timeout = '3s';

do $$
begin
  update public.events set tags = tags - 'registered'
   where slug = 'ailg-l' and join_mode = 'zoom'
     and tags->>'registered' = 'ailg-l_registered'
     and exists (select from public._migrations where name = '082_ailg_live_registered.sql');
  if not found then
    raise exception 'Reconcile the AILG Live registered mapping before rolling back 082';
  end if;
  delete from public._migrations where name = '082_ailg_live_registered.sql';
end $$;
