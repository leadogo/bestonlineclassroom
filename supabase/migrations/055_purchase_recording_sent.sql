-- MAR-5 part B: the workshop-recording email, ~3h after the buyer's session ends. Claimed before sending so a cron
-- overlap never sends twice; cleared if the send fails so the next run retries.
alter table purchases add column if not exists recording_sent_at timestamptz;
