# AILG Live controls · MAR-60

Use `/admin/live/ailg-l?date=2027-01-05` on a trusted admin device. With no date, the page selects the current or next session. The dated log stays readable after controls close. Session times use the verified Zoom window when present. Vacation dates are skipped.

## Deployment and rehearsal

Everything ships off. Main owns applying 069 after 067 and 068. William approves production changes, copy, sends and any new spend. Leave unset values unset until provisioned.

- Preview requires `live_events_enabled=1` and `live_control_enabled=1`. Sending also requires `zoom_attendance_enabled=1`, `live_sends_enabled=1` and the existing ActiveCampaign API URL and key.
- Booking requires `AILG_L_PITCH_TAG` set to `ailg-l_pitch` and Kaitlyn configured for this session. MAR-47 supplies `live_sessions.kaitlyn_bot_id`, `RECALL_API_KEY`, `RECALL_REGION` (default `us-east-1`) and `kaitlyn_zoom_enabled=1`. Removal works independently of messaging. Check [chat](https://docs.recall.ai/reference/bot_send_chat_message_create) and [leave](https://docs.recall.ai/reference/bot_leave_call_create) during rehearsal.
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

- Leave `KAI_CHECKOUT_URL` unset until MAR-45 supplies the HTTPS checkout page. The button stays disabled with “checkout page not set” until then. The displayed link and Kaitlyn’s post use that same URL.
- During the AC pause leave `KAI_PITCH_TAG`, `KAI_REJOIN_TAG` and `KAI_JOIN_FIELD_ID` unset. With the checkout configured, one confirmed press can post to the entire Zoom chat once per session. This requires `live_sends_enabled`, `zoom_attendance_enabled`, `kaitlyn_zoom_enabled`, a configured session bot and at least one eligible attendee in the Zoom feed. No personal messages or retries are queued. Removal remains independent of sending.
- After approval and provisioning, `KAI_PITCH_TAG=kail_pitch` selects individual sends. Verify the automation points to the same checkout. Late arrivals require another confirmed press. Only newly eligible people receive the pitch and the chat post never repeats. No-show texts also require a separate provisioned Katherine trigger in `KAI_REJOIN_TAG`, the Katherine personal join field in `KAI_JOIN_FIELD_ID` and `live_rejoin_enabled`. The same contact, consent, timing and delivery checks apply.
