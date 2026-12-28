# Katherine AI Live classroom

The classroom switch catalogue is in `src/lib/switches.ts`. Only `kai_live_enabled=1` enables Katherine. It defaults OFF and still requires `live_events_enabled=1`. Disabled Katherine registrations, status lookups, survey answers and links behave like unknown events or tokens. AILG Live retains the existing global switch.

| Slug | Zoom webinar | Calendar title fallback | FREA sign-up | AC fields and registration tags |
| --- | --- | --- | --- | --- |
| `ailg-l` | 86531146094 | AI Appointments LIVE Training | `/live-training` | FREA AILGL fields, `src:ailg-l`, `ailg-l_registered`, `ailg-l_<date>` |
| `kai-live` | 81730470332 | Katherine AI Live | `/katherine` | Both null pending MAR-76 |

The event row from 060 owns the webinar ID and default title. The live session supplies the occurrence ID, date and directory title overrides. Both events use `https://join.bookmoreshowings.com/<token>` and `/calendar/<token>` on that host. FREA sends the slug on next and register. Status resolves the original seat from a registration ID, repeat ID or token. Survey, join and calendar use the token alone.

Main applies 072 after review, before enabling Katherine. It adds five service-role functions based on the installed 059, 067 and 070 rules. Future changes to those rules must also consider the Katherine functions. To roll back, disable Katherine first, then use `072_kai_live.rollback.sql`. The rollback retains seats and consent.

MAR-76 must supply Katherine's own date, time, day, start, join and calendar fields and registration tags. Until then the classroom holds Katherine outcome writes before contact lookup or creation. Attendance previews remain available. AILG confirmation mail and email recovery stay AILG-only. FREA owns the Katherine kit, checkout and delivery.
