begin;
do $$
begin
  assert exists (select from public._migrations where name = '082_ailg_live_registered.sql');
  assert (select tags from public.events where slug = 'ailg-l' and join_mode = 'zoom')
    = '{"fixture":"preserve","registered":"ailg-l_registered"}'::jsonb;
  assert not exists (select from public.events where slug <> 'ailg-l' and tags->>'registered' = 'ailg-l_registered');
end $$;
rollback;
