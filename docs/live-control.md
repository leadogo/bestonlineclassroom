# AILG Live controls · MAR-60

Use `/admin/live/ailg-l?date=2027-01-05` on a trusted admin device. With no date, the page selects the current or next session. The dated log stays readable after controls close. Session times use the verified Zoom window when present. Vacation dates are skipped.

## Deployment and rehearsal

Everything ships off. Main owns applying 069 after 067 and 068. William approves production changes, copy, sends and any new spend. Leave unset values unset until provisioned.

- Preview requires `live_events_enabled=1` and `live_control_enabled=1`. Sending also requires `zoom_attendance_enabled=1`, `live_sends_enabled=1` and the existing ActiveCampaign API URL and key.
- Booking requires `AILG_L_PITCH_TAG` set to `ailg-l_pitch` and Kaitlyn configured for this session. MAR-47 supplies `live_sessions.kaitlyn_bot_id`, `RECALL_API_KEY`, `RECALL_REGION` (default `us-east-1`) and `kaitlyn_zoom_enabled=1`. Removal works independently of messaging. Check [chat](https://docs.recall.ai/reference/bot_send_chat_message_create) and [leave](https://docs.recall.ai/reference/bot_leave_call_create) during rehearsal.
- No-show texts require a separate MAR-43 SMS-only trigger in `AILG_L_REJOIN_TAG` and `live_rejoin_enabled=1`. Keep both unset pending William’s decision. The entire 15-minute window conflicts with 20-minute spacing after the starting text.
- Main must first verify the corresponding AC automations, including removing the trigger for future sessions, booking field 92, personal join field 89, consent, STOP, local 9 am–9 pm hours, 20-minute spacing and seven texts per rolling 24 hours. Only the sending automation can enforce limits across all MAR-43 messages. The desk never creates tags or automations.
- Rehearse first with William and Sagar as the only attendees, both on normal unblocked seats. Expect one text and email each, one chat post and zero on repeat. Confirm Kaitlyn exits on removal. Matched test or blocked seats count toward room occupancy but never receive sends. The 068 webhook leaves those seats unmatched at ingestion.

## Reading the log

The first booking reservation gives MAR-42 the offer time, `min(pressed_at)` for that event and date where `action='booking'`. A failed Zoom read allows a fresh confirmation for this session’s human join clicks only. No feed rows means wait for the first update.

A press reserves the whole audience before calling providers. Counts measure tags accepted by AC. Check AC and Roezan for delivery. A timeout, partial failure or interrupted worker leaves reservations in place to prevent duplicates. Reconcile those in the providers before any remediation. If chat fails, paste the displayed link. Rollback refuses to discard history or assigned bot IDs.
