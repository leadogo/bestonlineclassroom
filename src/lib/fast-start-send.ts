// Sending the Fast-Start emails (MAR-5), with Postmark link tracking off so the buyer token never sits in its click logs. The welcome: once per paid, unrefunded purchase, claimed on the row first so a Whop retry
// or a second run never sends twice; a failed send releases the claim. Used by the purchase webhook and by
// scripts/fast-start-welcome.ts (a purchase stored while the email was off).
// The recording email (part B) goes out by the same claim, ~3h after each buyer's own session ends (cron/fast-start-recording).
import { hasReplay } from "./recorded-events.ts";
import { db } from "./db.ts";
import { scheduleOf, sessionFor } from "./daily-schedule.ts";
import { getEvent } from "./events.ts";
import { AILG_LIVE } from "./live-events.ts";
import { accessToken, fastStartOn, fastStartRecording, fastStartUrl, fastStartWelcome, recordingAvailableAt, recordingState, withLogo } from "./fast-start.ts";
import { sendEmail } from "./postmark.ts";
import { toHtml } from "./reminders.ts";

/** The welcome email for one purchase, to any address, with no claim: the webhook's send (below) and Larry's resend
 * (fast-start-unlock.ts) both go through here, so the email and its link are the same. */
export function sendWelcomeTo(paymentId: string, to: string, firstName: string, event: string | null) {
  const w = fastStartWelcome(firstName, fastStartUrl(accessToken(paymentId, process.env.FAST_START_SECRET ?? "")));
  const tag = event === AILG_LIVE ? "fast-start-welcome-live" : "fast-start-welcome";
  return sendEmail({ to, subject: w.subject, text: w.text, html: withLogo(toHtml(w.text)), tag, trackLinks: false });
}

/** `copyTo`: one identical copy to a teammate after the buyer's send (the resend script's --copy). */
export async function sendFastStartWelcome(paymentId: string, copyTo?: string): Promise<"sent" | "off" | "skipped" | "failed"> {
  if (!fastStartOn(process.env)) return "off";
  const row = await db().from("purchases").select("registrant_id, email").eq("payment_id", paymentId).eq("status", "succeeded").is("refunded_at", null).maybeSingle();
  if (row.error || !row.data?.registrant_id) return "skipped";
  const reg = await db().from("registrants").select("first_name, email, event:events(slug)")
    .eq("id", row.data.registrant_id).maybeSingle<{ first_name: string | null; email: string | null; event: { slug: string } | null }>();
  const to = (row.data.email as string | null) ?? reg.data?.email;
  const first = reg.data?.first_name ?? "";
  const event = reg.data?.event?.slug ?? null;
  if (reg.error || !to) return "skipped";
  const claim = await db().from("purchases").update({ welcome_sent_at: new Date().toISOString() }).eq("payment_id", paymentId).eq("status", "succeeded").is("refunded_at", null).is("welcome_sent_at", null).select("id");
  if (claim.error || !claim.data?.length) return "skipped";
  const res = await sendWelcomeTo(paymentId, to, first, event);
  if (res.ok) {
    if (copyTo) console.log("[fast-start] copy", copyTo, (await sendWelcomeTo(paymentId, copyTo, first, event)).ok ? "sent" : "failed");
    return "sent";
  }
  console.error("[fast-start] welcome failed", { paymentId, error: res.error });
  const release = await db().from("purchases").update({ welcome_sent_at: null }).eq("payment_id", paymentId);
  if (release.error) console.error("[fast-start] welcome claim stuck", { paymentId, error: release.error.message });
  return "failed";
}

/** The kit unlocks three hours after the buyer's own session, even if the upload comes later. */
export async function buyerSession(registrantId: string | null) {
  if (!registrantId) return null;
  const reg = await db().from("registrants").select("first_name, email, session_date, event_id").eq("id", registrantId).maybeSingle();
  if (reg.error) throw reg.error;
  if (!reg.data) return null;
  const ev = await db().from("events").select("slug").eq("id", reg.data.event_id).maybeSingle<{ slug: string }>();
  if (ev.error) throw ev.error;
  const buyer = {
    event: ev.data?.slug ?? null,
    firstName: (reg.data.first_name as string | null) ?? null,
    email: (reg.data.email as string | null) ?? null,
  };
  if (buyer.event === AILG_LIVE) {
    // Live buyers keep the recording of their occurrence. Never substitute a room video or Zoom join URL.
    const live = await db().from("live_sessions").select("ends_at, recording_url")
      .eq("event_id", reg.data.event_id).eq("session_date", reg.data.session_date)
      .maybeSingle<{ ends_at: string; recording_url: string | null }>();
    if (live.error) throw live.error;
    return {
      ...buyer,
      availableAt: live.data ? recordingAvailableAt(new Date(live.data.ends_at)) : null,
      videoUrl: live.data?.recording_url ?? null,
    };
  }
  const event = buyer.event && hasReplay(buyer.event) ? await getEvent(buyer.event) : null;
  const session = event ? sessionFor(scheduleOf(event), reg.data.session_date) : null;
  return {
    ...buyer,
    availableAt: session ? recordingAvailableAt(session.end) : null,
    videoUrl: event?.video_url ?? null,
  };
}

/** Every unrefunded buyer whose session ended 3h+ ago gets the recording email once. Only after their welcome went out. */
export async function sendFastStartRecordings(now: Date, dry = false) {
  const out = { sent: 0, waiting: 0, failed: 0, noVideo: [] as string[], due: [] as string[] };
  if (!fastStartOn(process.env)) return { ...out, off: true };
  // Whop sales only: a free grant from Larry (MAR-34) gets no recording email; the recording shows on its page.
  const rows = await db().from("purchases").select("payment_id, registrant_id, email").eq("status", "succeeded").eq("source", "whop").is("refunded_at", null).not("welcome_sent_at", "is", null).is("recording_sent_at", null).limit(200);
  if (rows.error) throw rows.error;
  for (const { payment_id: paymentId, registrant_id, email } of rows.data ?? []) {
    const found = await buyerSession(registrant_id);
    // A resend to a corrected address (MAR-34) stored it on the purchase; the recording follows it.
    const b = found && email ? { ...found, email: email as string } : found;
    const state = b?.email ? recordingState(b.availableAt, b.videoUrl, now) : "waiting";
    if (state === "waiting") { out.waiting++; continue; }
    if (state === "no-video") { out.noVideo.push(paymentId); continue; }
    out.due.push(paymentId);
    if (dry) continue;
    const claim = await db().from("purchases").update({ recording_sent_at: now.toISOString() }).eq("payment_id", paymentId).eq("status", "succeeded").is("refunded_at", null).is("recording_sent_at", null).select("id");
    if (claim.error || !claim.data?.length) continue;
    const r = fastStartRecording(b!.firstName ?? "", b!.videoUrl!, fastStartUrl(accessToken(paymentId, process.env.FAST_START_SECRET ?? "")));
    const tag = b!.event === AILG_LIVE ? "fast-start-recording-live" : "fast-start-recording";
    const res = await sendEmail({ to: b!.email!, subject: r.subject, text: r.text, html: withLogo(toHtml(r.text)), tag, trackLinks: false });
    if (res.ok) { out.sent++; continue; }
    out.failed++;
    console.error("[fast-start] recording failed", { paymentId, error: res.error });
    const release = await db().from("purchases").update({ recording_sent_at: null }).eq("payment_id", paymentId);
    if (release.error) console.error("[fast-start] recording claim stuck", { paymentId, error: release.error.message });
  }
  return out;
}
