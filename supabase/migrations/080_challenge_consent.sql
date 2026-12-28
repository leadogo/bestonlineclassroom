set local lock_timeout = '3s';

-- MAR-95. Keep the decision and its entire receipt together when retaining a phone.
-- Patch only the known assignments in 067, its 072 clone and both seats in 075.
-- CREATE OR REPLACE keeps existing grants, seat locks, aliases and event scoping.
do $$
declare
  rpc text;
  definition text;
  col text;
  op text;
  keep text;
  prior text;
  guarded text;
begin
  foreach rpc in array array['register_live','kai_register_live','challenge_register_live'] loop
    definition := pg_get_functiondef(('public.' || rpc || '(jsonb)')::regprocedure);
    op := case when rpc='challenge_register_live' then '=' else ' = ' end;
    if position('phone=coalesce(excluded.phone,r.phone)' in replace(definition,' ',''))=0
       or position('SECURITY DEFINER' in definition)>0 then
      raise exception 'Unexpected % phone upsert', rpc;
    end if;

    -- For single-day events, retain 062/063 behavior when neither submission has a phone.
    keep := case when rpc='challenge_register_live' then 'excluded.phone is null'
                 else 'excluded.phone is null and r.phone is not null' end;
    foreach col in array array['sms_consent','consent_version','consent_text','consent_at',
      'consent_received_at','consent_ip','consent_user_agent','consent_page_url'] loop
      prior := col || op || 'excluded.' || col;
      guarded := col || op || format('case when %s then r.%I else excluded.%I end',keep,col,col);
      if cardinality(string_to_array(definition,prior))<>2 then
        raise exception 'Unexpected % assignment in %', col, rpc;
      end if;
      definition := replace(definition,prior,guarded);
    end loop;
    execute definition;
  end loop;
end $$;
