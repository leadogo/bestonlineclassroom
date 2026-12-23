-- Roezan 8b addendum (MAR-28, Reed Dec 13): when a Katherine/GHL/manual opt-out was pushed to Roezan through the Zap
-- (SMS_OPTOUT_ROEZAN_PUSH_ENABLED, OFF by default). Additive; rollback: alter table sms_opt_outs drop column roezan_pushed_at.
alter table sms_opt_outs add column if not exists roezan_pushed_at timestamptz;
