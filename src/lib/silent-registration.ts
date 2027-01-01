import type { SupabaseClient } from "@supabase/supabase-js";
import { currentOrNextSession, scheduleOf } from "./daily-schedule.ts";
import { db } from "./db.ts";
import { getEvent } from "./events.ts";
import { offDays } from "./off-days.ts";
import { KAI_R } from "./recorded-events.ts";
import { emailHash, isTestIdentity, newToken, normalizeEmail, type RegisterInput } from "./registrants.ts";

export const recordings = ["ailg-r", KAI_R] as const;
export type Recording = typeof recordings[number];
export type Person = Pick<RegisterInput, "first_name" | "email" | "phone">;

export function invitationsEnabled(email: string, env = process.env) {
  const address = normalizeEmail(email);
  if (env.silent_recording_registration_enabled !== "1" || !address || isTestIdentity(address)) return false;
  const only = env.SILENT_RECORDING_ONLY_EMAIL?.trim().toLowerCase();
  return !only || address === only;
}

export async function recordingSeat(person: Person, slug: Recording, activate: boolean,
  client: SupabaseClient = db(), now = new Date()) {
  const event = await getEvent(slug);
  if (!event) throw Error("Recording unavailable");
  const session = currentOrNextSession(scheduleOf(event, await offDays()), now);
  const { data, error } = await client.rpc("recording_seat", {
    p_slug: slug, p_date: session.date, p_token: activate ? newToken() : null,
    p_person: { email: person.email, first_name: person.first_name, phone: person.phone, email_hash: emailHash(person.email) },
  });
  if (error) throw Error("Recording seat unavailable");
  return data as string | null;
}

// Run only after the caller has saved the real registration. A retry repairs
// either missing reservation without invoking the normal registration senders.
export async function reserveRecordings(person: Person, reserve = recordingSeat, slugs: readonly Recording[] = recordings) {
  if (!invitationsEnabled(person.email)) return [];
  const results = await Promise.allSettled(slugs.map(slug => reserve(person, slug, false)));
  if (results.some(r => r.status === "rejected")) console.warn("[seat-links] reservation pending");
  return slugs.filter((_, i) => results[i].status === "fulfilled");
}
