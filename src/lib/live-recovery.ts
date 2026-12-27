import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { liveJoinUrl, liveSession } from "./live-events.ts";
import type { sendEmail } from "./postmark.ts";
import { emailHash, normalizeEmail, TOKEN_RE } from "./registrants.ts";

// Only invoked after the same response has gone out for every address.
export async function recoverLink(db: SupabaseClient, raw: string, ip: string, secret: string, send: typeof sendEmail) {
  const email = normalizeEmail(raw);
  if (!secret || !email || !/^[a-z0-9._%+'-]+@[a-z0-9.-]+$/i.test(email)) return;
  const digest = (value: string) => createHmac("sha256", secret).update("live-recovery:" + value).digest("hex");
  const limit = await db.rpc("allow_live_recovery", { p_network: digest(ip), p_recipient: digest(email) });
  if (limit.error || limit.data !== true) return;
  const session = await liveSession(db);
  if (!session) return;
  const seat = await db.from("registrants").select("email, token").eq("event_id", session.eventId)
    .eq("session_date", session.details.session_date).is("blocked_at", null).eq("email_hash", emailHash(email)).maybeSingle();
  if (seat.error || seat.data?.email !== email || !TOKEN_RE.test(seat.data.token)) return;
  const link = liveJoinUrl(seat.data.token);
  await send({
    to: seat.data.email, subject: "Your AI Appointments LIVE Training link",
    text: "Open your private link to join the training. Please keep it to yourself.\n\n" + link,
    html: `<p><a href="${link}">Join AI Appointments LIVE Training</a></p><p>This link is just for you. Please keep it private.</p>`,
    tag: "live-link-recovery", trackLinks: false,
  });
}
