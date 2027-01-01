# AILG Live links

Use the classroom registration response for the live confirmation page and email. Keep `live_events_enabled` off until Main has deployed the links code and prepared the live schema, session list and private lookup, consent and calendar changes (059 through 063). The booking page has its own switch.

## Join

Use `join_url` as returned, even when Zoom is pending. It points to `https://join.bookmoreshowings.com/<code>`. The code is the seat’s token. A repeat sign-up for the same session can have a new site registration ID while keeping that code.

The bare join host accepts a recovery request. Every address gets the same check-your-inbox screen and sign-up link. The server can send the branded URL to the current seat’s inbox through Postmark. Recovery allows 30 requests per IP in 15 minutes. Only a matching seat counts toward the 3 requests per address in that window. The server derives a recovery key from REGISTER_SECRET using HKDF. If the limiter is unavailable, no email goes out.

## Zoom attendance webhook

Use `https://www.bestonlineclassroom.com/api/webhooks/zoom` to avoid a redirect. The join host blocks API requests.

The feed requires migration 068, `ZOOM_ACCOUNT_ID` and the Zoom subscription signing secret. The handler reads `ZOOM_WEBHOOK_SECRET` first and falls back to `ZOOM_WEBHOOK_SECRET_TOKEN` only when the first key is absent. An empty primary value disables verification and returns 503. Both URL validation and participant events require a fresh signature.

## Consent evidence

Apply 063 after 062. It works before or after the 060 session seed. The classroom records when it received the request (`consent_received_at`) alongside the time reported by the site (`consent_at`), the first IP from the site’s `x-vercel-forwarded-for` header, the user agent and the sign-up page. The stored URL keeps only the origin, path and `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and `utm_content` parameters.

Consent text, version and the SMS decision are required. Missing or invalid optional fields become null, including on a repeat submission. A warning identifies each invalid field by name only. The registration response omits the evidence.

Keep consent evidence for 5 years. A repeat submission replaces the evidence on the seat with the latest decision. Archive receipt times before clearing them for a 063 rollback.

## Calendar

Use ordinary links with referrer suppression and prefetch disabled. Keep the branded code and all personal URLs out of logs, event properties, link trackers and previews. The classroom accepts these GET paths on the join host.

| Path | Result |
| --- | --- |
| `/calendar/<code>` | Single .ics on iPhone, iPad or Mac, Google Calendar on other devices |
| `/calendar/<code>/google` | Google Calendar event editor |
| `/calendar/<code>/outlook` | Outlook work account editor (outlook.office.com) |
| `/calendar/<code>/apple` | Inline calendar file |
| `/calendar/<code>/ics` | Calendar file download |

AILG Live and Katherine Live links use the full scheduled window in `live_sessions`, currently 7–9 PM Eastern. The personal join URL appears in the location and description. Apple and ICS files carry a 15-minute alarm. The web editors leave reminder settings to the user. The same link follows the next date after a missed session. Opening the calendar never claims a seat. If no dates remain, it shows the next-session message.

The AILG Live admin page counts join taps per session and calendar button taps by Eastern day. Only the first tap for a seat and provider counts for the next 10 minutes. Repeat taps still open the calendar. A calendar tap means someone requested a file or opened an editor. Only the provider knows whether the event was saved. Recorded classroom links and reporting stay on their existing paths.
