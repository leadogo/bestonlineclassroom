set local lock_timeout = '3s';

-- Seconds from live_sessions.starts_at. Until set, every Zoom joiner attended.
alter table events add column pitch_at_seconds integer check (pitch_at_seconds >= 0);
