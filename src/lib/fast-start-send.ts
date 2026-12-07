// Sending the Fast-Start welcome (MAR-5): once per paid, unrefunded purchase, claimed on the row first so a Whop retry
// or a second run never sends twice; a failed send releases the claim. Used by the purchase webhook and by
// scripts/fast-start-welcome.ts (a purchase stored while the email was off).
import { db } from "./db.ts";
import { accessToken, fastStartOn, fastStartUrl, fastStartWelcome } from "./fast-start.ts";
import { sendEmail } from "./postmark.ts";
import { toHtml } from "./reminders.ts";

export async function sendFastStartWelcome(paymentId: string): Promise<"sent" | "off" | "skipped" | "failed"> {
  if (!fastStartOn(process.env)) return "off";
  const row = await db().from("purchases").select("registrant_id").eq("payment_id", paymentId).eq("status", "succeeded").is("refunded_at", null).maybeSingle();
  if (row.error || !row.data?.registrant_id) return "skipped";
  const reg = await db().from("registrants").select("first_name, email").eq("id", row.data.registrant_id).maybeSingle();
  if (reg.error || !reg.data?.email) return "skipped";
  const claim = await db().from("purchases").update({ welcome_sent_at: new Date().toISOString() }).eq("payment_id", paymentId).eq("status", "succeeded").is("refunded_at", null).is("welcome_sent_at", null).select("id");
  if (claim.error || !claim.data?.length) return "skipped";
  const w = fastStartWelcome(reg.data.first_name ?? "", fastStartUrl(accessToken(paymentId, process.env.FAST_START_SECRET ?? "")));
  const res = await sendEmail({ to: reg.data.email, subject: w.subject, text: w.text, html: toHtml(w.text), tag: "fast-start-welcome" });
  if (res.ok) return "sent";
  console.error("[fast-start] welcome failed", { paymentId, error: res.error });
  const release = await db().from("purchases").update({ welcome_sent_at: null }).eq("payment_id", paymentId);
  if (release.error) console.error("[fast-start] welcome claim stuck", { paymentId, error: release.error.message });
  return "failed";
}
