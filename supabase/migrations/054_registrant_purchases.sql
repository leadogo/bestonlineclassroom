-- MAR-5: the bridge offer's purchases (the Katherine starter kit on Whop), stored against the registrant so show-up and
-- bookings split by buyer. futurerealestateagent's Whop webhook writes here (POST /api/registrants/purchase); one row
-- per Whop payment, a refund flips the same row. No contact details: the registrant row already holds those.
create table if not exists purchases (
  id uuid primary key default gen_random_uuid(),
  payment_id text not null unique,
  registrant_id uuid references registrants(id) on delete set null,
  site_registration_id uuid,
  product text not null,
  status text not null check (status in ('succeeded', 'refunded')),
  amount numeric(10, 2),
  currency text,
  purchased_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists purchases_registrant on purchases (registrant_id);
create index if not exists purchases_site_rid on purchases (site_registration_id);
alter table purchases enable row level security;
-- The VIP welcome email (MAR-5): claimed before sending so a Whop retry never sends twice; cleared if the send fails.
alter table purchases add column if not exists welcome_sent_at timestamptz;
-- The site's Hyros order + #leads-webinars line, once per sale and once per refund: claimed as the very last step of the
-- request, so a failure before it (a 500, a timeout) leaves it unclaimed and Whop's retry announces it.
alter table purchases add column if not exists announced_at timestamptz;
alter table purchases add column if not exists refund_announced_at timestamptz;
