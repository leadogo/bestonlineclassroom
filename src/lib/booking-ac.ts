import type { SupabaseClient } from "@supabase/supabase-js";
import { acApi, activeCampaignConfigured, addTag, contactTagIds, removeContactTag } from "./activecampaign.ts";

const PENDING = "507";
const DONE = "508";
type Job = {
  email: string; call_time: string; call_end: string | null; event_slug: string;
  cancelled: boolean; phase: "booked" | "done" | "remove"; revision: number; lease_until: string;
};

export type CallDetails = { call_time?: string | null; call_end?: string | null; event_slug?: string | null };

// Old Leadogo batches have only booked_at, the creation time. Preserve those
// imports without inventing a call date or writing a Classroom funnel as source.
export function callDetails(input: CallDetails) {
  const start = Date.parse(input.call_time ?? "");
  const slug = typeof input.event_slug === "string" ? input.event_slug.trim() : "";
  // Leadogo sends the stable numeric calendar ID plus its optional display label.
  // Preserve legacy slugs and pass the whole source through to CALL_SOURCE (96).
  if (!Number.isFinite(start) || !slug || slug.length > 200) return {};
  if (!/^[a-z0-9_-]+$/i.test(slug) && !/^iclosed-[1-9]\d* \([^\p{Cc}\p{Zl}\p{Zp}]+\)$/u.test(slug)) return {};
  const end = Date.parse(input.call_end ?? "");
  return { call_time: new Date(start).toISOString(), event_slug: slug, call_end: end > start ? new Date(end).toISOString() : null };
}

async function writeFields(id: string, job: Job) {
  type Field = { id: string; field: string; value: string };
  const existing = new Map<string, Field>();
  for (let offset = 0; ; offset += 100) {
    const page = await acApi<{ fieldValues: Field[] }>(`/contacts/${id}/fieldValues?limit=100&offset=${offset}`);
    if (!page) throw Error("Booking fields unavailable");
    for (const row of page.fieldValues) existing.set(String(row.field), row);
    if (page.fieldValues.length < 100) break;
  }
  for (const [field, value] of [["95", new Date(job.call_time).toISOString().replace(".000Z", "Z")], ["96", job.event_slug]]) {
    const prior = existing.get(field);
    if (prior?.value === value) continue;
    const saved = await acApi(prior ? "/fieldValues/" + prior.id : "/fieldValues", {
      method: prior ? "PUT" : "POST", body: JSON.stringify({ fieldValue: { contact: id, field, value } }),
    });
    if (!saved) throw Error("Booking field write failed");
  }
}

// The database decides which transition is due. AC reads only identify the
// existing contact and its field/tag associations. Never sync or create a contact.
export async function applyBooking(job: Job, now: number) {
  const found = await acApi<{ contacts: { id: string; email: string }[] }>("/contacts?email=" + encodeURIComponent(job.email));
  if (!found) throw Error("Booking contact lookup failed");
  if (found.contacts.length === 0) return { due_at: null };
  const [contact] = found.contacts;
  if (found.contacts.length !== 1 || contact.email.trim().toLowerCase() !== job.email || !/^\d+$/.test(contact.id)) {
    throw Error("Ambiguous booking contact");
  }
  const id = contact.id;
  const tags = await contactTagIds(id);
  if (!tags) throw Error("Booking tags unavailable");
  const remove = async () => {
    const pending = tags.get(PENDING);
    if (pending && !await removeContactTag(pending)) throw Error("Pending removal failed");
    return { due_at: null };
  };
  if (job.cancelled || job.phase === "remove") return remove();
  const start = Date.parse(job.call_time);
  const removeAt = start + 7 * 86_400_000;
  // The public AILG booking page advertises a 45-minute call.
  const end = job.call_end ? Date.parse(job.call_end) : start + 45 * 60_000;
  if (job.phase === "booked") {
    await writeFields(id, job);
    if (now < removeAt && !tags.has(PENDING) && !await addTag(id, PENDING)) throw Error("Pending tag failed");
  }
  if (now < end) return { phase: "done", due_at: new Date(end).toISOString() };
  if (!tags.has(DONE) && !await addTag(id, DONE)) throw Error("Done tag failed");
  if (now >= removeAt) return remove();
  return { phase: "remove", due_at: new Date(removeAt).toISOString() };
}

// Run after import and on the outcomes cron. A crashed worker's lease expires.
// A concurrent cancellation or rebooking retains its own due time and revision.
export async function syncBookings(db: SupabaseClient, budgetMs: number) {
  if (!activeCampaignConfigured()) return;
  const until = Date.now() + budgetMs;
  try {
    while (Date.now() < until) {
      const { data: job, error } = await db.rpc("claim_booking_ac").maybeSingle<Job>();
      if (error) throw error;
      if (!job) return;
      const next = await applyBooking(job, Date.now()).catch(() => {
        console.error("[booking-ac] AC unavailable, retry queued");
        return { due_at: new Date(Date.now() + 60_000).toISOString() };
      });
      const saved = await db.from("booking_ac").update({ ...next, lease_until: null })
        .eq("email", job.email).eq("lease_until", job.lease_until).eq("revision", job.revision).select("revision");
      if (saved.error) throw saved.error;
      if (!saved.data?.length) {
        const released = await db.from("booking_ac").update({ lease_until: null })
          .eq("email", job.email).eq("lease_until", job.lease_until);
        if (released.error) throw released.error;
      }
    }
  } catch {
    console.error("[booking-ac] DB unavailable, retry on next sweep");
  }
}
