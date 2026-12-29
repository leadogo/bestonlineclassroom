// Read-only by default. An explicit --send and payment ID or --all are both
// required to backfill the approved guide. Never print an email or token.
import { db, pageAll } from "../src/lib/db.ts";
import { guideReady } from "../src/lib/vip-assets.ts";
import { postmarkConfigured } from "../src/lib/postmark.ts";
import { sendMissingGuide } from "../src/lib/challenge-vip.ts";

const [target, flag, ...extra] = process.argv.slice(2);
if (extra.length || (flag && flag !== "--send") || (target !== "--all" && !/^pay_[\w]{1,100}$/.test(target ?? ""))) {
  throw Error("Usage: node scripts/vip-guide.ts <pay_ID|--all> [--send]");
}
if (!guideReady()) throw Error("Set the approved CHALLENGE_GUIDE_URL first");
if (flag && !postmarkConfigured()) throw Error("Postmark unavailable");

const store = db();
const rows = await pageAll<{ payment_id: string }>((from,to) => {
  const query = store.from("challenge_vip").select("payment_id").eq("welcome","sent")
    .is("refunded_at",null).is("needs_refund",null).is("guide",null);
  if (target !== "--all") query.eq("payment_id", target);
  return query.order("payment_id").range(from,to);
});
console.log(rows.length, "eligible VIP purchases");
if (flag === "--send") {
  for (const { payment_id } of rows) console.log(payment_id, await sendMissingGuide(store, payment_id));
}
