# Katherine AI Live classroom

The classroom switch catalogue is in `src/lib/switches.ts`. Only `kai_live_enabled=1` enables Katherine. It defaults OFF and still requires `live_events_enabled=1`. Disabled Katherine registrations, status lookups, survey answers and links behave like unknown events or tokens. AILG Live retains the existing global switch.

| Slug | Zoom webinar | Calendar title fallback | FREA sign-up | AC fields and registration tags |
| --- | --- | --- | --- | --- |
| `ailg-l` | 86531146094 | AI Appointments LIVE Training | `/live-training` | FREA AILGL fields, `src:ailg-l`, `ailg-l_registered`, `ailg-l_<date>` |
| `kai-live` | 81730470332 | Katherine AI Live | `/katherine` | FREA KAIL fields 97–104, `src:kai-live`, `kail_registered`, `kail_<date>` |

The event row from 060 owns the webinar ID and default title. The live session supplies the occurrence ID, date and directory title overrides. Both events use `https://join.bookmoreshowings.com/<token>` and `/calendar/<token>` on that host. FREA sends the slug on next and register. Status resolves the original seat from a registration ID, repeat ID or token. Survey, join and calendar use the token alone.

Main applies 072 after review, before enabling Katherine. It adds five service-role functions based on the installed 059, 067 and 070 rules. Future changes to those rules must also consider the Katherine functions. To roll back, disable Katherine first, then use `072_kai_live.rollback.sql`. The rollback retains seats and consent.

FREA gates signup writes with `live_ac_enabled`. Classroom uses the existing `live_outcomes_enabled` cron after the attendance review is ready. The existing tags are `kail_attended` (515, last exit at or after checkout, or any positive visit without a pitch), `kail_leftearly` (519, last exit before the pitch), `kail_stayed` (521, attended with at least 45 minutes in the room) and `kail_noshow` (517). The cron creates the corresponding `kail_YYYY-MM-DD_<outcome>` tags on first write after a successful lookup finds no match. It holds missing rolling tags for retry and keeps `kail_registered` when the contact has a later seat.

AILG confirmation mail and email recovery stay AILG-only. FREA owns the Katherine kit, checkout and delivery.
