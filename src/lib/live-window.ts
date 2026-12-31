import { setTimeout as delay } from "node:timers/promises";
import { acApi, acApiWithStatus, activeCampaignConfigured, addTag, contactTagIds, removeContactTag } from "./activecampaign.ts";
import { db, pageAll } from "./db.ts";
import { AILG_LIVE } from "./live-events.ts";
import { normalizeEmail } from "./registrants.ts";

// in_window_ailgl is provisioned. Never create a tag or sync a contact here.
const TAG = "525";
const WINDOW_MS = 48 * 60 * 60_000;
const BATCH_SIZE = 500;
type Contacts = { contacts: { email: string; id: string }[] };

// Distinguish a missing contact from a failed lookup in the backfill report.
async function existingContact(email: string) {
  const { status, body } = await acApiWithStatus<Contacts>("/contacts?email=" + encodeURIComponent(email));
  if (status === 404 || body?.contacts?.length === 0) return null;
  const hit = body?.contacts?.[0];
  if (body?.contacts?.length !== 1 || !hit?.id || normalizeEmail(hit.email) !== email) {
    throw Error("AC contact lookup failed");
  }
  return hit.id;
}

export async function tagLiveRegistration(email: string) {
  try {
    let id = await existingContact(email);
    // FREA starts its contact sync only after Classroom returns the seat.
    if (!id) {
      await delay(2000);
      id = await existingContact(email);
    }
    if (id && await addTag(id, TAG)) return;
  } catch {
    // The hourly sweep retries from actual membership, including lost callbacks.
  }
  console.warn("[live-window] registration tag pending");
}

async function membership(signal: AbortSignal) {
  const tagged = new Map<string, string>();
  // Finish paging before deleting anything, or offsets would skip contacts.
  for (let offset = 0; ; offset += 100) {
    signal.throwIfAborted();
    const page = await acApi<Contacts>(`/contacts?tagid=${TAG}&limit=100&offset=${offset}`, { signal });
    if (!Array.isArray(page?.contacts)) throw Error("AC membership unavailable");
    for (const row of page.contacts) {
      const email = normalizeEmail(row.email);
      if (email && row.id) tagged.set(email, String(row.id));
    }
    if (page.contacts.length < 100) return tagged;
  }
}

type Session = { event_id: string; session_date: string; starts_at: string };
type Seat = { email: string | null; session_date: string };

async function liveWindows(signal: AbortSignal) {
  // Even a moved or cancelled occurrence uses its current advertised start.
  const sessions = await pageAll<Session>((from, to) => db().from("live_sessions")
    .select("event_id,session_date,starts_at,event:events!inner(slug,join_mode)")
    .eq("event.slug", AILG_LIVE).eq("event.join_mode", "zoom")
    .order("session_date").range(from, to).abortSignal(signal));
  const event = sessions[0]?.event_id;
  if (!event) throw Error("Live schedule unavailable");
  const ends = new Map(sessions.map(s => [s.session_date, Date.parse(s.starts_at) + WINDOW_MS]));
  const now = Date.now();
  const open = [...ends].filter(([, end]) => end > now).map(([date]) => date);
  const active = new Map<string, number>();
  if (open.length) {
    const seats = await pageAll<Seat>((from, to) => db().from("registrants")
      .select("email,session_date").eq("event_id", event).in("session_date", open)
      .not("email", "is", null).neq("source", "test").order("id").range(from, to).abortSignal(signal));
    for (const seat of seats) {
      const email = normalizeEmail(seat.email);
      if (email) active.set(email, Math.max(active.get(email) ?? 0, ends.get(seat.session_date)!));
    }
  }

  // Re-read after the AC lookup. A new seat during the sweep, an unknown
  // date or an email with no matching Classroom registration cannot clear 525.
  async function expired(email: string) {
    const seats = await pageAll<Pick<Seat, "session_date">>((from, to) => db().from("registrants")
      .select("session_date").eq("event_id", event).eq("email", email).neq("source", "test")
      .order("id").range(from, to).abortSignal(signal));
    return seats.length > 0 && seats.every(s => (ends.get(s.session_date) ?? Infinity) <= Date.now());
  }
  return { active, expired };
}

export async function syncLiveWindow({ dry, backfill = false }: { dry: boolean; backfill?: boolean }) {
  if (!activeCampaignConfigured()) throw Error("ActiveCampaign not configured");
  const signal = backfill ? new AbortController().signal : AbortSignal.timeout(240_000);
  const { active, expired } = await liveWindows(signal);
  const tagged = await membership(signal);
  const result = { dry, active: active.size, added: 0, removed: 0, wouldAdd: 0, wouldRemove: 0,
    missing: 0, failed: 0, truncated: false };
  // Successful changes drop out next time. Rotate misses so a prefix of absent
  // contacts cannot exhaust every run. The one-time script can finish in full.
  const clear = backfill ? [] : [...tagged.keys()].filter(email => !active.has(email));
  const add = [...active.keys()].filter(email => !tagged.has(email));
  const work = [...clear, ...add];
  const offset = Math.floor(Date.now() / 3_600_000) * BATCH_SIZE;
  for (let i = 0; i < work.length; i++) {
    if (signal.aborted || (!backfill && i >= BATCH_SIZE)) {
      result.truncated = true;
      break;
    }
    const email = work[(i + offset) % work.length];
    try {
      const id = tagged.get(email);
      if (id) {
        const tags = await contactTagIds(id);
        if (!tags) {
          // A contact can disappear between the membership and tag reads.
          if (await existingContact(email)) result.failed++;
          else result.missing++;
          continue;
        }
        const link = tags.get(TAG);
        if (!link || !await expired(email)) continue;
        if (dry) result.wouldRemove++;
        else if (await removeContactTag(link)) result.removed++;
        else result.failed++;
      } else {
        const cid = await existingContact(email);
        if (!cid) { result.missing++; continue; }
        if (active.get(email)! <= Date.now()) continue;
        if (dry) result.wouldAdd++;
        else if (await addTag(cid, TAG)) result.added++;
        else result.failed++;
      }
    } catch {
      result.failed++;
    }
  }
  return result;
}
