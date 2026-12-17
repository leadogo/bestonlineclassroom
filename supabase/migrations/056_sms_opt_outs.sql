-- Roezan 8b (MAR-28): the shared STOP list. A STOP (or a soft "no thanks", item 7) on either texting number lands here
-- through POST /api/hooks/sms-opt-out; Katherine and AC (tag sms-opt-out) skip these phones. Not registrants.blocked_at:
-- that blocks room access. cleared_at is the manual undo from /admin/blocked. Additive only; rollback: drop table sms_opt_outs.
create table if not exists sms_opt_outs (
  phone_e164 text primary key,
  source text not null check (source in ('roezan', 'ghl', 'katherine', 'manual', 'soft')),
  reason text,
  keyword text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ac_tagged_at timestamptz,
  cleared_at timestamptz
);
create index if not exists sms_opt_outs_last_seen on sms_opt_outs (last_seen_at);
-- Service role only: RLS on, no policies.
alter table sms_opt_outs enable row level security;
