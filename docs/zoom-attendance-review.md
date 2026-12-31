# Zoom attendance review · MAR-42

Both switches default OFF. William approves production changes, activation, sends and spend. Main owns 069 (booking presses) and 071 (private reviews) after 067 and 068. No extra migration is needed for release.

## Collect and compare

`zoom_attendance_enabled` controls the feed, review job and admin list. Keep `live_outcomes_enabled` OFF during staging. Every five minutes the authenticated `/api/cron/zoom-attendance` job looks for non-Vacation sessions from 30 minutes to **one day** after the verified Zoom end, falling back to the scheduled end. Turning collection on more than one day after an event skips that night. Incomplete reports and reports with no positive-length matched visits get six hourly retries within that window. If every match is zero-length, the review stays on hold and the job alerts after the last retry. Exhaustion or missing feed deliveries raise an alert.

Slack receives totals only. A failed post retries from the saved review. **Registered = joined + no-show + held.** A seat with conflicting identities and no reliable visit is held and gets no tags. Unmatched counts Zoom identities separately. Booked counts distinct eligible seats with a scheduled booking. Overlapping visits count once, gaps add no time, and a seat with only zero-length visits counts as a no-show once another seat has a positive-length visit.

## Release Jan 5

1. An admin opens the [Jan 5 attendance review](https://bestonlineclassroom.com/admin/live/ailg-l/attendance?date=2027-01-05) after the Slack report. Compare seats, visits and totals with Zoom. If anything differs, leave the report unconfirmed until corrected. Jan 5 never releases automatically.
2. Check the first booking press for that event and date. If nobody pressed it, enter the actual offer time in Eastern time within the session. A failed read of 069 blocks release. Only AILG Live uses the offer. A dropout of at most 120 seconds spanning the offer counts if the person rejoins.
3. With William's approval and both switches on, confirm the match and choose **Release tags for this session**. The first confirmation records the admin ID, timestamp, offer and manual flag in `live_attendance_reviews.review.release`. A repeat press preserves that audit. Later nights qualify automatically after Slack, except AILG Live still needs a manual release if there was no booking press. Challenge requires directory day `d1` or `d2`.

## ActiveCampaign handoff

The existing 15-minute MAR-73 outcomes cron processes released seats from the last eight days with both switches on. Its authenticated `?dry=1` preview shows one primary dated `tag` per seat and all `tags` to apply. Main pre-provisions exact AC names before release, except for dated Katherine outcome tags, which the cron creates on first write. Missing required tags and ID 447 block that seat. The writer retains old outcomes and clears the configured registration tag (`kail_registered` for Katherine, otherwise `events.tags.registered`) last unless a later registration exists.

Use prefixes `ailgl`, `kail`, `chal_d1`, `chal_d2` with permanent and dated suffixes, e.g. `ailgl_attended` and `ailgl_2027-01-05_attended`. MAR-43 must choose **one** branch for this date, checking `leftearly` before `attended`, then `noshow`. At 15–44 minutes both tags apply and only the left-early follow-up runs. Permanent tags can span several nights. `ailgl_stayed_offer` is separate. Keep unapproved automations off. This app sends no follow-up messages.
