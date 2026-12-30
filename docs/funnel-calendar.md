# Funnel Calendar

William and Main edit the Funnel Calendar spreadsheet. Main adds this line to **How to use**.

> Change dates here; the site updates by 5 AM next day (or ask Main to sync now).

The requested Vercel schedule is fixed at 10:00 UTC. That is 5 AM Eastern in winter and **6 AM Eastern during daylight saving time**. Include that seasonal exception alongside the note.

## What the sync reads

- **Live Events 2027** uses Date in A, Event in C and Status in F. Use Sheets dates, YYYY-MM-DD, `Jan 5, 2027` or `Tue, Jan 5, 2027`. A status can include a note after the first word. The accepted event names are AILG Live, Katherine AI Live, AI Realtor Challenge, Day 1 and AI Realtor Challenge, Day 2. The comma before each Day is part of the name.
- On and Moved open the verified night. Vacation, Skipped and removing a future row close it as Vacation and remove its managed calendar event. Preserve the entire year's schedule in the tab. A cleared row inside the data block or an invalid value stops the run. Delete the entire row to remove a night.
- **Daily Plan** uses the Date and AILG-R webinar headers on row 3, with data in rows 4–373. The webinar column is currently Q. Use On or Off independently of ad mode. Dates absent from Daily Plan keep their previous setting.
- The sync uses the three Classroom webinar IDs and reads Zoom occurrences with GET. An unverified opening is held. Closing an unoccupied night needs no Zoom match. Main reconciles the exact date, time, occurrence ID and Challenge day in Zoom and Classroom before retrying. The sync cannot provision new Classroom rows or move personal links. A missing replacement also protects the original date from removal.
- Existing live readers and signup use the same database. Recorded callers and FREA use the off-day snapshot. GET `/api/ailgr/off-days` returns dates only. An empty result means every day is open. Both sites fall back to Dec 24–25, 2026 if their read fails. Classroom allows 30 seconds of shared caching and FREA revalidates after 60 seconds.

## Activation by Main and William

1. Main applies `084_funnel_calendar.sql` through the migration runner after 083. Keep the scheduled deployment without Google credentials until the dry run is approved.
2. Create a separate private Google calendar named **Live Events** once. Copy its secondary calendar ID ending in `@group.calendar.google.com` into `LIVE_CALENDAR_ID`. Never use primary. The code only accesses that ID, verifies the calendar name and manages individually tagged events without guests. Each block is 7–9 PM Eastern including Challenge Day 2. There is no stored durable host URL, so the description repeats the title.
3. William authorizes offline access with `https://www.googleapis.com/auth/spreadsheets.readonly` and `https://www.googleapis.com/auth/calendar.events`. [Google's events scope](https://developers.google.com/workspace/calendar/api/auth) covers all accessible calendars. For provider-side isolation, use a dedicated Google identity with Viewer access to the sheet and event editing permission only on Live Events among William's calendars. Share Live Events with William. Keep the grant private.
4. Set `DIRECTORY_SHEET_ID` to the Funnel Calendar ID on MAR-117. Supply `DIRECTORY_CLIENT_ID`, `DIRECTORY_CLIENT_SECRET`, `DIRECTORY_REFRESH_TOKEN` and `LIVE_CALENDAR_ID` in Main's secure environment. Use the existing Zoom account credentials, service-role DB connection, Slack bridge and `CRON_SECRET`. Never paste tokens into a URL, ticket or log.
5. Before enabling production credentials, run the following in a secure shell with the production read credentials and the Google grant. It prints only the diff, counts, stage and holds. OAuth token requests are required. No schedule, alert, lock or calendar writes occur.

```sh
node --input-type=module <<'JS'
import { db } from "./src/lib/db.ts"
import { syncDirectory } from "./src/lib/live-directory.ts"
const result = await syncDirectory(db(), process.env, fetch, Date.now(), true)
console.log(JSON.stringify(result, null, 2))
JS
```

6. Main posts the dry diff on MAR-117 and resolves unexpected changes. After approval set production credentials and send a bearer-authenticated POST to `/api/cron/live-directory?now=1`. Add `&dry=1` for a preview. Vercel uses authenticated GET at `0 10 * * *`. Check Jan 5 through Mar 31 against the sheet, expecting 6 AILG Live, 10 Katherine AI Live and 12 Challenge nights. Verify a second preview has no unexpected changes. William can then delete his hand-made recurring entries.

## Recovery

More than five applicable schedule changes across both tabs (excluding held nights) or an occupied closure holds the whole plan. Initial creation of calendar copies is separate from schedule changes. The service-only overload of `sync_live_directory` commits statuses, event IDs and off-day changes together and checks occupancy again under lock. Existing registration data, Zoom links and funnel settings remain intact.

Watch the run log for seen, changed and held counts. Check the Slack alert and response on a failure. Google and Postgres have separate transactions. If a write fails, the job attempts to undo confirmed calendar edits. An outage or lost response can leave the calendar out of date. Preview again and reconcile by private event key before relying on it. Recreated events can have new IDs. If the database or alert bridge is unavailable, check Vercel logs directly.

For rollback, remove the scheduled call and stop manual runs. Keep 084 and the last stored schedule. The schema rollback refuses to discard active sync data.
