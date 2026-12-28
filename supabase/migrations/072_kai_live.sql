set local lock_timeout = '3s';

-- MAR-44b. Like 070, use the installed definitions to preserve the directory,
-- consent, wall and locking rules. CREATE only. Existing AILG RPCs stay intact.
do $$
declare
  signature text;
  definition text;
  original_name text;
  target text;
begin
  foreach signature in array array['register_live(jsonb)', 'live_link(text,boolean)',
      'claim_live_zoom(uuid)', 'save_live_answer(text,text)', 'reseat_live_link(text,text)']
  loop
    definition := pg_get_functiondef(('public.' || signature)::regprocedure);
    original_name := 'CREATE OR REPLACE FUNCTION public.' || split_part(signature,'(',1) || '(';
    if not starts_with(definition, original_name) or position('SECURITY DEFINER' in definition) > 0 then
      raise exception 'Unexpected public.% definition', signature;
    end if;
    definition := replace(definition, original_name, 'CREATE FUNCTION public.kai_' || split_part(signature,'(',1) || '(');
    if signature = 'reseat_live_link(text,text)' then
      if position('MAR-80' in definition) = 0 or position('from live_link(p_token,true)' in definition) = 0
          or position('lateral live_link(r.token, true)' in definition) = 0 then
        raise exception 'Expected 067 and 070 before 072';
      end if;
      definition := replace(definition, ' live_link(', ' kai_live_link(');
    else
      if position('e.slug = ''ailg-l''' in definition) = 0 then
        raise exception 'Expected AILG-only public.%', signature;
      end if;
      definition := replace(definition, 'e.slug = ''ailg-l''', 'e.slug = ''kai-live''');
    end if;
    execute definition;
    target := 'public.kai_' || signature;
    execute 'revoke all on function ' || target || ' from public, anon, authenticated';
    execute 'grant execute on function ' || target || ' to service_role';
  end loop;
end $$;
