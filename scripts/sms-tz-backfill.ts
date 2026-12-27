// One-off (MAR-30): writes `sms_tz` onto the AC contacts of everyone registered for an upcoming session, so AC's texting
// automations can hold texts outside 9 AM to 9 PM recipient-local. New registrants get it from ensureContact.
// Dry run by default (counts only, no AC call); --apply creates the field if missing and writes the values. It never
// creates a contact and never tags or sends.
// Run: doppler run -p bestonlineclassroom -c prd -- node --no-warnings scripts/sms-tz-backfill.ts [--apply]
import { parseArgs } from "node:util";
import { acApi, activeCampaignConfigured, contactId, smsTzFieldId } from "../src/lib/activecampaign.ts";
import { LIVE_SLUG_FILTER } from "../src/lib/events.ts";
import { db, pageAll } from "../src/lib/db.ts";
import { smsTz, UNKNOWN } from "../src/lib/sms-tz.ts";

const { values } = parseArgs({ options: { apply: { type: "boolean", default: false } } });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

type Reg = { email: string | null; phone: string | null; created_at: string };
const regs = await pageAll<Reg>((from, to) =>
  db().from("registrants").select("email, phone, created_at, event:events!inner(slug)").not("event.slug", "in", LIVE_SLUG_FILTER).gte("session_date", today).neq("source", "test").not("email", "is", null).not("phone", "is", null).order("created_at").order("id").range(from, to),
);
// One value per contact: the newest registration's phone.
const byEmail = new Map<string, string>();
for (const r of regs) byEmail.set(String(r.email).toLowerCase(), smsTz(r.phone));
const counts: Record<string, number> = {};
for (const tz of byEmail.values()) counts[tz] = (counts[tz] ?? 0) + 1;
console.log(JSON.stringify({ sessionsFrom: today, registrations: regs.length, contacts: byEmail.size, unknown: counts[UNKNOWN] ?? 0, byZone: counts }, null, 1));
if (!values.apply) {
  console.log("dry run; pass --apply to write");
  process.exit(0);
}

if (!activeCampaignConfigured()) throw new Error("ActiveCampaign is not configured");
const field = await smsTzFieldId();
if (!field) throw new Error("could not find or create the sms_tz field");
let written = 0, noContact = 0, failed = 0;
for (const [email, tz] of byEmail) {
  const cid = await contactId(email);
  if (!cid) { noContact++; continue; }
  const r = await acApi("/fieldValues", { method: "POST", body: JSON.stringify({ fieldValue: { contact: cid, field, value: tz } }) });
  if (r) written++; else failed++;
}
console.log(JSON.stringify({ field, written, noContact, failed }));
