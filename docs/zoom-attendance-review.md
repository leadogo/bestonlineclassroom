# Zoom attendance review · MAR-42

The feed and review job share `zoom_attendance_enabled`, default OFF. Main owns migration 071 after 067 and 068 and any activation. Keep `live_outcomes_enabled` OFF during staging. The existing MAR-73 writer is independent until the release step lands.

Every five minutes the authenticated `/api/cron/zoom-attendance` job checks for an eligible Zoom session ending at least 30 minutes ago. It uses the verified Zoom end when present, skips Vacation and looks back one day. Empty, incomplete or entirely unmatched reports stay pending for six hourly retries. An exhausted report raises an alert. Missing webhook deliveries raise an alert with the report counts.

`live_attendance_reviews.review` holds counts and per-seat IDs, intervals in epoch milliseconds, seconds and flags. Overlapping visits count once. A 15–44 minute visit qualifies as both attended and left early. Only the left-early follow-up should run. Conflicting identities are held out of no-show counts. Booked counts distinct eligible registrants with a scheduled booking.

The Slack notice contains totals only. A failed post retries from the saved review. On Jan 5 Main must compare the list with Zoom before release. This job never writes tags, releases a session or contacts registrants.
