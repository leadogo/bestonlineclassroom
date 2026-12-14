// One-off (MAR-28 addendum, Reed Dec 13): loads Roezan's opt-out export into sms_opt_outs, so Katherine's feeds mark
// those phones too. Roezan has no API; the CSV is PII and lives outside the repo (never commit it). Insert-only: a
// phone already on the list (from the hook, or cleared by hand) is left as it is. No AC calls, no sends.
// Dry run by default (counts only). Run:
//   doppler run -p bestonlineclassroom -c prd -- node --no-warnings scripts/sms-opt-out-backfill.ts <path.csv> [--apply]
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { db } from "../src/lib/db.ts";
import { roezanExportRows } from "../src/lib/sms-opt-out.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { apply: { type: "boolean", default: false } } });
if (!positionals[0]) throw new Error("usage: sms-opt-out-backfill.ts <path.csv> [--apply]");
const { rows, badPhone, duplicates } = roezanExportRows(readFileSync(positionals[0], "utf8"));

const already = new Set<string>();
for (let i = 0; i < rows.length; i += 200) {
  const { data, error } = await db().from("sms_opt_outs").select("phone_e164").in("phone_e164", rows.slice(i, i + 200).map((r) => r.phone_e164));
  if (error) throw new Error(error.message);
  for (const d of data ?? []) already.add(String(d.phone_e164));
}
const fresh = rows.filter((r) => !already.has(r.phone_e164));
console.log(JSON.stringify({ phones: rows.length, badPhone, duplicates, alreadyListed: already.size, toInsert: fresh.length }));
if (!values.apply) {
  console.log("dry run; pass --apply to write");
  process.exit(0);
}
let inserted = 0;
for (let i = 0; i < fresh.length; i += 500) {
  const now = new Date().toISOString();
  const batch = fresh.slice(i, i + 500).map((r) => ({ ...r, last_seen_at: now }));
  const { data, error } = await db().from("sms_opt_outs").upsert(batch, { onConflict: "phone_e164", ignoreDuplicates: true }).select("phone_e164");
  if (error) throw new Error(`batch ${i}: ${error.message}`);
  inserted += data?.length ?? 0;
}
console.log(JSON.stringify({ inserted }));
