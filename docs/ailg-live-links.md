# AILG Live links

Use the classroom registration response for the live confirmation page and email. Keep `live_events_enabled` off until Main has deployed the links code and prepared the live schema, session list and private lookup functions (059, 060 and 061). The booking page has its own switch.

## Join

Use `join_url` as returned, even when Zoom is pending. It points to `https://join.bookmoreshowings.com/<code>`. The code is the seat’s token. A repeat sign-up for the same session can have a new site registration ID while keeping that code.

The bare join host accepts a recovery request. Every address gets the same check-your-inbox screen and sign-up link. The server can send the branded URL to the current seat’s inbox through Postmark. Recovery allows 3 requests per address and 30 per IP in 15 minutes. If the limiter is unavailable, no email goes out.

## Calendar

Use ordinary links with referrer suppression and prefetch disabled. Keep the branded code and all personal URLs out of logs, event properties, link trackers and previews. The classroom accepts these GET paths on the join host.

| Path | Result |
| --- | --- |
| `/calendar/<code>` | Date and four calendar choices |
| `/calendar/<code>/google` | Google Calendar event editor |
| `/calendar/<code>/outlook` | Outlook event editor |
| `/calendar/<code>/apple` | Inline calendar file |
| `/calendar/<code>/ics` | Calendar file download |

Each choice uses the seat’s actual session and places the branded join URL in the location and description. Apple and ICS files carry a 15-minute alarm. The web editors leave reminder settings to the user. An expired code leads to the ended-session page, never to a different occurrence.

The AILG Live admin page counts join taps per session and calendar button taps by Eastern day. A calendar tap means someone requested a file or opened an editor. Only the provider knows whether the event was saved. Recorded classroom links and reporting stay on their existing paths.
