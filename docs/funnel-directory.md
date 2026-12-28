# Funnel Directory · MAR-54

Run `node scripts/seed-directory.mjs > /tmp/directory.json` to generate a local Sheets batchUpdate body. The optional first argument overrides the snapshot path under `~/.claude/lanes/data/zoom-2027/`. No credentials or network access are used.

After William approves production setup, Main imports once into a new blank **Funnel Directory** spreadsheet in **2027 Funnel Planning**. Keep Sessions and Funnels. Remove the blank tab. Use text dates (YYYY-MM-DD), 24-hour Eastern times and text IDs. William presents by default, Sagar is backup. Main fills blank commercial fields from the approved offer, deck and campaign settings before use.

The protected last column compares each row with the verified snapshot. After rebuilding an occurrence, Main updates its IDs and replaces that row’s formula with the new verified values. Never import over an edited directory. The scheduled reader has no write access.
