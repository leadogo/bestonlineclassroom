// Sends the Fast-Start welcome to purchases stored while the email was off (MAR-5). Idempotent: the claim on
// welcome_sent_at means a second run sends nothing. Run: doppler run -p bestonlineclassroom -c prd -- node scripts/fast-start-welcome.ts [payment_id] [--copy <email>]
import { db } from "../src/lib/db.ts";
import { sendFastStartWelcome } from "../src/lib/fast-start-send.ts";

const args = process.argv.slice(2);
const copyAt = args.indexOf("--copy");
const copyTo = copyAt >= 0 ? args.splice(copyAt, 2)[1] : undefined;
const only = args[0];
const q = db().from("purchases").select("payment_id").eq("status", "succeeded").eq("source", "whop").is("refunded_at", null).is("welcome_sent_at", null);
const { data, error } = only ? await q.eq("payment_id", only) : await q;
if (error) throw new Error(error.message);
for (const { payment_id } of data ?? []) console.log(payment_id, await sendFastStartWelcome(payment_id, copyTo));
console.log(`${data?.length ?? 0} purchase(s) checked`);
