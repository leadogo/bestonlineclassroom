// One registration (SPEC-registration-webhook.md): POST /api/register's core, shared with the kit purchase that arrives
// without a registration id (MAR-5, Dec 7), so a Whop buyer is registered exactly the way an opt-in is.
import { offDays } from "@/lib/off-days";
import { KAI_R } from "./recorded-events.ts";
import { after } from "next/server";
import { db } from "@/lib/db";
import { sendConfirmation } from "@/lib/mailer";
import { tagNow } from "@/lib/tagging";
import { getEvent, type EventRow } from "@/lib/events";
import { scheduleOf, signupSession, type Session } from "@/lib/daily-schedule";
import { emailHash, isTestIdentity, newToken, type RegisterInput } from "@/lib/registrants";

export type Registered = { ok: true; id: string; token: string; event: EventRow; session: Session; created: boolean } | { ok: false; status: 404 | 500; error: string };

/** Idempotent on event + session date + email: a retry (or a second opt-in) returns the existing registrant. */
export async function register(input: RegisterInput): Promise<Registered> {
  const event = await getEvent(input.event).catch(() => null);
  if (!event) return { ok: false, status: 404, error: "Unknown event" };
  const schedule = scheduleOf(event, await offDays());
  const session = signupSession(schedule, input.session_date);

  const existing = await db().from("registrants").select("id, token").eq("event_id", event.id).eq("session_date", session.date).eq("email", input.email).maybeSingle();
  if (existing.error) return { ok: false, status: 500, error: "Lookup failed" };
  if (existing.data) return { ok: true, ...existing.data, event, session, created: false };

  const token = newToken();
  const inserted = await db()
    .from("registrants")
    .insert({
      event_id: event.id,
      session_date: session.date,
      token,
      first_name: input.first_name,
      email: input.email,
      email_hash: emailHash(input.email),
      phone: input.phone || null,
      source: isTestIdentity(input.email) ? "test" : input.source,
      site_registration_id: input.registration_id,
      attribution: input.attribution,
    })
    .select("id, token")
    .single();
  if (inserted.error) {
    // A concurrent retry won the unique index: return its row.
    const again = await db().from("registrants").select("id, token").eq("event_id", event.id).eq("session_date", session.date).eq("email", input.email).maybeSingle();
    if (!again.data) {
      console.error("[register] insert failed", { code: inserted.error.code, message: inserted.error.message });
      return { ok: false, status: 500, error: "Could not register" };
    }
    return { ok: true, ...again.data, event, session, created: false };
  }
  const { id } = inserted.data;
  // The encore has its own follow-up flow. Do not send the AILG confirmation.
  if (event.slug !== KAI_R && !isTestIdentity(input.email)) {
    const person = { id, first_name: input.first_name, email: input.email, token };
    after(async () => {
      await sendConfirmation(person, event, session);
      await tagNow(id, "registered");
    });
  }
  return { ok: true, id, token, event, session, created: true };
}
