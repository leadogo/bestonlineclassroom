-- MAR-106. Registration uses the signup tag. Reviewed attendance keeps
-- generating its own ailgl_ history in attendance-release.
set local lock_timeout = '3s';

do $$
begin
  update public.events
     set tags = tags || '{"registered":"ailg-l_registered"}'::jsonb
   where slug = 'ailg-l' and join_mode = 'zoom'
     and jsonb_typeof(tags) = 'object' and not (tags ? 'registered');
  -- Only claim a key we added, so rollback cannot remove a prior mapping.
  if not found then
    raise exception 'Check the AILG Live event and existing registered mapping before applying 082';
  end if;
end $$;
