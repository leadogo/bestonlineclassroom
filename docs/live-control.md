# AILG Live controls · MAR-60

Use `/admin/live/ailg-l?date=2027-01-05` on a trusted admin device. With no date, the page selects the current or next session. The dated log stays readable after controls close. Session times use the verified Zoom window when present. Vacation dates are skipped.

## Deployment and rehearsal

Everything ships off. Main owns applying 069 after 067 and 068. William approves production changes, copy, sends and any new spend. Leave unset values unset until provisioned.

- Preview requires `live_events_enabled=1` and `live_control_enabled=1`. Sending also requires `zoom_attendance_enabled=1`, `live_sends_enabled=1` and the existing ActiveCampaign API URL and key.
- Booking requires `AILG_L_PITCH_TAG` set to `ailg-l_pitch` and Kaitlyn configured for this session. MAR-47 supplies `live_sessions.kaitlyn_bot_id`, `RECALL_API_KEY`, `RECALL_REGION` (default `us-west-2`) and `kaitlyn_zoom_enabled=1`. Removal works independently of messaging. Check [chat](https://docs.recall.ai/reference/bot_send_chat_message_create) and [leave](https://docs.recall.ai/reference/bot_leave_call_create) during rehearsal.
- No-show texts require a separate MAR-43 SMS-only trigger in `AILG_L_REJOIN_TAG` and `live_rejoin_enabled=1`. Keep both unset pending William’s decision. The entire 15-minute window conflicts with 20-minute spacing after the starting text.
- **Main pre-flight before every event** — Remove `ailg-l_pitch` from repeat attendees in ActiveCampaign so the next tag can trigger a new send. Verify the corresponding AC automations, booking field 92, personal join field 89, consent, STOP, local 9 am–9 pm hours, 20-minute spacing and seven texts per rolling 24 hours. Only the sending automation can enforce limits across all MAR-43 messages. The desk never creates tags or automations.
- Rehearse first with William and Sagar as the only attendees, both on normal unblocked seats. Expect one text and email each, one chat post and zero on repeat. Confirm Kaitlyn exits on removal. Matched test or blocked seats count toward room occupancy but never receive sends. The 068 webhook leaves those seats unmatched at ingestion.

## Reading the log

The first booking reservation gives MAR-42 the offer time, `min(pressed_at)` for that event and date where `action='booking'`. A failed Zoom read allows a fresh confirmation for this session’s human join clicks only. No feed rows means wait for the first update.

The server rechecks who qualifies at confirmation and reserves up to the confirmed count. “Sent to M of N” counts AC tags accepted out of that original number. Check AC and Roezan for delivery. Only the first booking press requests a Zoom chat post. If chat fails, paste the link manually.

**Re-send to failures** requires a new admin confirmation. It targets only currently eligible seats whose latest result for this session and action is `error`, including a second 429 or work left at 270 seconds. Review ambiguous provider timeouts in AC first. Tagged, skipped and pending seats stay excluded. Unknown results after an interrupted write require manual reconciliation. No-show checks include other registrations with the same phone, both at reservation and before tagging.

Rollback refuses to discard history or assigned bot IDs.

## Katherine AI Live controls (MAR-85)

Use `/admin/live/kai-live?date=2027-01-06` on a trusted admin device. Main owns migration 074 after review. It adds a service-role reservation function and reuses the 069 log. The internal `booking` action records the checkout pitch for this event. Disable `kai_control_enabled` before rollback. The log survives rollback.

All switches ship off. Preview requires `live_events_enabled`, `live_control_enabled` and `kai_control_enabled`. Public registration has its own switch. The room count uses the same Zoom attendance feed and time window as AILG.

- Use `https://thefuturerealestateagent.com/katherine/buy` for `KAI_CHECKOUT_URL`. The original MAR-45 checkout URL also maps to this link, retaining campaign parameters. See [MAR-148](mar-148.md) for failover. If the URL is missing, the button stays disabled with “checkout page not set”. The displayed link and Kaitlyn’s post use that same URL.
- Before Main sets `KAI_PITCH_TAG`, the pitch is chat-only. Leave `KAI_REJOIN_TAG` and `KAI_JOIN_FIELD_ID` unset until separately approved. With the checkout configured, one confirmed press can post to the entire Zoom chat once per session. This requires `live_sends_enabled`, `zoom_attendance_enabled`, `kaitlyn_zoom_enabled`, a configured session bot and at least one eligible attendee in the Zoom feed. No personal messages or retries are queued. Removal remains independent of sending.
- After MAR-142 merges, Main sets `KAI_PITCH_TAG=kail_pitch` (ActiveCampaign tag ID 537) for individual pitch tagging. Keep the automations inactive until William approves sending. Verify the automation points to the same checkout. Late arrivals require another confirmed press. Only newly eligible people receive the pitch and the chat post never repeats. No-show texts also require a separate provisioned Katherine trigger in `KAI_REJOIN_TAG`, the Katherine personal join field in `KAI_JOIN_FIELD_ID` and `live_rejoin_enabled`. The same contact, consent, timing and delivery checks apply.

## Kaitlyn in Zoom (MAR-47)

Main applies 076 after 075. Leave `kaitlyn_zoom_enabled` off through both PRs. The minute cron needs the live events switch and CRON_SECRET. From ten minutes before verified Zoom start (scheduled start as fallback) until end, it reserves one creation attempt per active webinar occurrence. Missing credentials or an invalid invitation leave the reservation open for the next tick. Never clear a reservation after a timeout without checking Recall for an existing bot. A failed join or poll shows red and alerts the internal Slack desk once until recovery. A stale status cannot stay green. Paste the link manually and remove the panelist in Zoom if needed. Switch-off stops joins, status requests and posts. Emergency removal remains available to authorized admins with a configured key and session bot. A failed leave keeps the bot eligible for polling when enabled.

Main configures the server in Doppler with RECALL_API_KEY, RECALL_REGION, RECALL_ZOOM_EMAIL (Kaitlyn’s invited non-host identity) and RECALL_PANELIST_URLS (JSON keyed by Zoom webinar ID, each value a dedicated HTTPS Zoom panelist invitation with tk). Never use a registrant or host link. Verify panelist permissions in the rehearsal. The Zoom participant list is authoritative. Allow 299 other seats and have a person cover webinar Q&A.

Use the dated admin URL for each occurrence. The Challenge page requires `challenge_live_enabled`, live controls and `kaitlyn_zoom_enabled`. It has no audience actions. Remove before closing that page or use the Zoom host controls. During the AC pause leave AILG_L_PITCH_TAG unset for a separate confirmed public booking post. Manual links require `live_sends_enabled` and fresh presence. Set optional public HTTPS URLs with AILG_L, KAI_LIVE or CHALLENGE followed by _REPLAY_URL or _WORKBOOK_URL. The server rechecks the exact link. Each link is reserved once per bot. Check Zoom on an ambiguous response. The dated log shows acknowledged posts only. Rollback requires switching off, reconciling bots and archiving activity first.

### Signed Zoom chat (47b)

Apply 077 after 076. The server needs the [Recall workspace verification secret](https://docs.recall.ai/docs/authenticating-requests-from-recallai) as RECALL_WEBHOOK_SECRET, separate from the API key. Set NEXT_PUBLIC_APP_URL to the correct HTTPS classroom origin and KAITLYN_ZOOM_DESK_TS to the internal desk parent timestamp in SLACK_CHAT_CHANNEL_ID. Verify the existing Slack bridge and Kaitlyn classifier in the test environment. Recall receives a [participant events only configuration](https://docs.recall.ai/docs/receiving-chat-messages) with zero retention. Check Zoom permissions and actual public chat receipt on the test webinar. A green status verifies presence alone.

The webhook requires a signature over the raw body within five minutes. It accepts only public attendee chat for an active assigned bot. It uses the recorded AILG knowledge base read-only, accepts only approved answer rows and discards model drafts. Price questions get “William covers that live in a few minutes”. Hard questions go to the internal thread with the first name. There is no approved holding line on MAR-47, so no public acknowledgement. The database reserves at most one automated post per room per ten seconds and one per participant per two minutes. Suppressed replies are never queued. The controls stay independent. The team should monitor both chat and the desk, especially during bursts.

For rollback, remove bots, disable the switch and archive receipts. Roll back 077 before 076. Neither rollback clears the existing bot IDs or the recorded room.
