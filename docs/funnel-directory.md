# Funnel Directory · MAR-54

Run `node scripts/seed-directory.mjs > /tmp/directory.json` to generate a local Sheets batchUpdate body. The optional first argument overrides the snapshot path under `~/.claude/lanes/data/zoom-2027/`. No credentials or network access are used.

After William approves production setup, **the Sheet owner must run the import**. The protected Zoom check column has no listed editors. Import once into a new blank **Funnel Directory** spreadsheet in **2027 Funnel Planning**. Keep Sessions and Funnels. Remove the blank tab. Use text dates (YYYY-MM-DD), 24-hour Eastern times and text IDs. William presents by default, Sagar is backup. Main fills blank commercial fields from the approved offer, deck and campaign settings before use.

The protected last column compares each row with the verified snapshot. After rebuilding an occurrence, the owner updates its IDs and replaces that row’s formula with the new verified values. Never import over an edited directory. The scheduled reader has no write access.

## Read-only sync

Ships OFF. Main owns migration 067, credentials and activation after approval. **Apply 067 before deploying these readers**, even with sync OFF. The switch `live_directory_enabled=1` controls the writer. Turning it OFF stops cron I/O and freezes the last good cache. The picker, calendar, outcomes and registration still exclude Vacation. Before first sync they use the 060 seed.

- Give the reader Viewer access only. Use `DIRECTORY_SHEET_ID`, `DIRECTORY_CLIENT_ID`, `DIRECTORY_CLIENT_SECRET` and `DIRECTORY_REFRESH_TOKEN` from a grant limited to `spreadsheets.readonly`. The existing Zoom grant must read details for all three recurring webinars. Verify access before activation.
- Vercel calls `/api/cron/live-directory` every 15 minutes using `CRON_SECRET`. The job reads actual Zoom times. Occurrence IDs are opaque, including the six moved dates. The Sheet shows snapshot differences, the cache and Slack flag live differences. No Zoom changes or customer messages.
- The service-only transaction updates existing future sessions and their seat dates together. Mark time off as Vacation only on empty sessions. If seats exist, the job preserves the date and personal links, reports one Slack alert until resolved and retries the other rows. It ignores past sessions and other years except a Dec 31 move to Jan 1, 2028 marked Moved. Removing a row leaves its cached session intact. An empty, unrecorded session can take a verified replacement occurrence on the same date. Reconcile existing seats with Main before replacing an occupied occurrence.
- For a failed read or transaction, the previous cache stays in use. Slack claims are stored in the classroom DB and reset after recovery. Monitor cron failures separately if the DB or Slack bridge is down. Disable the cron and revert the readers before rolling back 067. The rollback refuses to discard synced data.
