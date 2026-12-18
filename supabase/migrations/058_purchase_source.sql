-- MAR-34: Larry's "unlock fast track 1 for <email>". A free grant is a purchases row so the buyer page accepts it
-- unchanged, marked source 'grant' (payment_id grant_<uuid>, amount 0) so it never counts as a sale: every sales
-- reader filters source = 'whop'. `email`: where the Fast-Start emails go when set (a grant's address, or a resend's
-- corrected address); it wins over the registrant's email. One grant per product and address.
alter table purchases add column if not exists source text not null default 'whop';
alter table purchases add constraint purchases_source_check check (source in ('whop', 'grant'));
alter table purchases add column if not exists granted_by text;
alter table purchases add column if not exists email text;
create index if not exists purchases_email on purchases (lower(email));
create unique index if not exists purchases_one_grant on purchases (product, lower(email)) where source = 'grant';
