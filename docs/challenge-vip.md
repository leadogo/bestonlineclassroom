# AI Realtor Challenge VIP · MAR-92

This is a money change. Main coordinates review, application of migrations 079 and 081 and the live rehearsal with William. No production provisioning runs during build, migration or checkout.

## Before the first sale

1. William approved the CMA prompt, CRM texts and welcome email via Main on Dec 28. Blank copy or missing personal placeholders block checkout. Verify `FAST_START_PDF_URL`, `FAST_START_AI_TRAINING_URL` and `VIP_PLANNER_URL` open for a signed-out buyer.
2. Use the licensed host of Challenge webinar `85742914769`. Day 1 runs 7–9 PM ET. Day 2 runs 7–8:30 PM ET. Main verifies all 22 pairs against the live occurrence IDs, then updates each Day 2 individually via [Update a webinar](https://developers.zoom.us/docs/api/meetings/#tag/webinars/PATCH/webinars/{webinarId}) using `PATCH /v2/webinars/85742914769?occurrence_id=<Day 2 ID>` with `{"duration":90}`. Leave the series and Day 1 unchanged. Re-read Zoom and verify 22 two-hour Mondays and 22 ninety-minute Tuesdays starting at 7 PM ET. The server-to-server app needs `meeting:read:meeting:admin`, `meeting:write:registrant:admin`, `meeting:read:list_registrants:admin`, `meeting:read:registrant:admin` and `meeting:update:registrant_status:admin`. Creating the series via API also needs `meeting:write:meeting:admin`. Reactivate the app after adding scopes.
3. `node scripts/provision-vip.ts` prints the proposed request locally. Once authorized, Main can run it once with `--apply` and `CHALLENGE_VIP_HOST` set to the licensed host's Zoom user ID. Check Zoom before retrying any uncertain create. Store only the resulting numeric meeting ID in `CHALLENGE_VIP_MEETING_ID`. Keep the public registration URL private. Never manually approve public requests.
4. The series spans Tuesdays from Jan 12 through Dec 7, 2027 from 8:30 to 9 PM New York time. The 22 Challenge pairs have irregular gaps. Remove unused Tuesdays in Zoom and verify all 22 actual dates against `challenge_pair` before opening sales. The service only accepts an exact 8:30 PM Eastern start on Day 2, a 30-minute meeting, manual registration per occurrence, waiting room on, join before host off, both Zoom notification settings off and `allow_multiple_devices=false`. The [Zoom Meetings API](https://developers.zoom.us/docs/api/meetings/) describes `registrants_restrict_number` as a total registrant cap. Recheck the series if dates change.
5. After 079, Main applies 081 and deploys Classroom before FREA. Migration 081 shortens Day 2 in the seed and on directory sync. It keeps the original Zoom response in the directory and caps old two-hour Day 2 windows for Kaitlyn and personal links. Existing receipts and Zoom registrations stay pinned. Verify a fresh two-event calendar download. Previously downloaded files do not update automatically. Verify the shared registration secret, Postmark, Slack bridge, cron authentication, Recall workspace, desk thread and dedicated non-host identity. FREA reads the hidden one-time $29.97 USD plan from `WHOP_CHALLENGE_KIT_PLAN_ID`. Keep `LIVE_SEAT_SECRET` stable through outstanding checkouts. No new enable flag.

## Rehearsal and delivery

Set `CHALLENGE_VIP_FREE_PROMOS` in **both FREA and Classroom** to the approved one-use code for the rehearsal. Both services trim and uppercase each comma-separated entry and require an exact match. An unset or blank list rejects every $0 charge. Clear the code in both apps after the test. Whop enforces the single-use limit.

William uses a one-use 100% promo from his own Challenge registration. Check one TEST line in #leads-webinars, one Hyros Purchase, one Postmark delivery, seven private links at launch, one approved Zoom registrant for the right date and a VIP button on the original browser’s confirmation page. Check an unrelated browser, the public registration waiting for approval and a second device. Do not put private links or buyer information in tickets.

The host uses the Day 2 admin roster for priority questions. Admit Kaitlyn from the waiting room with the paid guests. She uses her own staff registration. If needed, the host can remove her directly in Zoom. A room with a bot claim but no saved bot ID is stopped and gets one alert claim in `challenge_vip_rooms.alert_claimed_at`. Check Recall and Slack before any manual action. Never retry an uncertain join automatically.

The Day 1 replay is the workshop recording. A second email waits for both `live_sessions.recording_url` values for that cohort and the end of Day 2. The payment cutoff is the start of Day 2. VIP runs from 8:30 to 9 PM Eastern on Day 2. Public chat closes at 8:30 PM. The separate VIP bot can enter the waiting room from 8:20 PM and its chat window closes at 9 PM.

Main refunds the test in Whop and checks one refund line, removal from the Zoom occurrence, no VIP button on reload and a 404 for all private links. A refund blocks future link use immediately. Previously downloaded files or externally hosted assets already opened cannot be recalled. Rollback of 079 refuses to run while payment rows or unmatched refund records exist.

The FREA webhook queues a PostHog `purchase_completed` event after its response for a confirmed active VIP receipt. Retries share the payment UUID. Hyros owns the Meta Purchase. Verify the native Whop integration during rehearsal.

## Reconciliation

A payment with invalid proof, unexpected amount, missing buyer or seat, a duplicate seat or email, a missed cutoff or unavailable delivery is acknowledged with a `needs_refund` receipt. It has no access token. Verify the payment ID in Whop before refunding. A refund of a duplicate must leave the original purchase active.

A reserved delivery may already have reached the buyer. Check the provider history before reconciling that slot. The worker claims one Slack alert per payment and clears `due_at` for manual review. If `alert_claimed_at` exists without `alert_sent_at`, check Slack manually. A new refund can still schedule cancellation. A temporary Zoom registration failure gets up to three attempts before manual review. Refund cancellation remains retryable until confirmed.

## Optional guide delivery after MAR-102

Launch does not require the guide. Once both apps ship and William approves the content, Main sets `CHALLENGE_GUIDE_URL` to `https://thefuturerealestateagent.com/katherine/guide/open` in Classroom. Only this exact destination enables the guide. The private VIP link checks refund status and redirects with a signed guide-only proof. FREA stores that proof in a secure cookie and checks it against the active payment through the authenticated `/api/live/vip` guide action on each page load. New welcome emails include the private guide link and mark the guide delivered with the welcome.

For existing VIP buyers, run `node scripts/vip-guide.ts --all` with the target environment to preview the eligible count. Substitute a specific Whop payment ID for `--all` to target one buyer. Only with approval to send, append `--send`. This sends a guide-only email to active buyers with a delivered welcome and no prior guide claim. An ambiguous send stays reserved. The script does not resend the welcome or change the replay schedule.
