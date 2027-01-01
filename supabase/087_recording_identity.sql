-- Main runs this standalone, outside the transactional migration runner.
create index concurrently registrant_recording_identity on public.registrants(event_id,email,session_date);
