// Tags in ActiveCampaign (SPEC-analytics.md): find the contact by email, find or create the tag, attach it.
// Same account and key as the site (Doppler). Best-effort and idempotent: ActiveCampaign ignores a repeat.
import { smsTz, smsTzWriteEnabled } from "./sms-tz.ts";
const BASE = (process.env.ACTIVECAMPAIGN_API_URL ?? "").replace(/\/$/, "");
const KEY = process.env.ACTIVECAMPAIGN_API_KEY ?? "";

export function activeCampaignConfigured(): boolean {
  return Boolean(BASE && KEY);
}

/** ActiveCampaign allows 5 requests a second per account: calls are paced at least this far apart (one module clock, so concurrent callers queue), and a 429 is retried once after a breath (SPEC-post-session.md, A). */
const PACE_MS = 210;
let nextSlot = 0;
async function paced(interval = PACE_MS): Promise<void> {
  // For a stricter client, reserve from the actual wake-up time even if a timer ran late.
  if (interval > PACE_MS) {
    while (nextSlot > Date.now()) await new Promise(r => setTimeout(r, nextSlot - Date.now()));
  }
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + interval;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

export type AcClient = { base: string; key: string; send: typeof fetch; interval: number };

/** One call: the status and the parsed body (null when not OK). A 429 is retried once after a breath that also holds every other caller on this instance. */
async function apiRaw<T>(path: string, init: RequestInit = {}, client?: AcClient, retried = false): Promise<{ status: number; body: T | null }> {
  await paced(client?.interval);
  const timeout = AbortSignal.timeout(10_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const headers = { "Api-Token": client?.key ?? KEY, "content-type": "application/json", ...(init.headers ?? {}) };
  const res = await (client?.send ?? fetch)(`${client?.base ?? BASE}/api/3${path}`, { ...init, headers, signal });
  if (res.status === 429 && !retried) {
    // Push the queue back, never pull it forward: concurrent callers already hold slots further out than this.
    const delay = client ? Math.max(1500, Number(res.headers.get("retry-after")) * 1000 || 0) : 1500;
    nextSlot = Math.max(nextSlot, Date.now() + delay);
    await new Promise((r) => setTimeout(r, delay));
    return apiRaw<T>(path, init, client, true);
  }
  if (!res.ok) {
    if (res.status !== 404 && res.status !== 422) console.error("[activecampaign]", path.split("?")[0], res.status);
    return { status: res.status, body: null };
  }
  return { status: res.status, body: res.status === 204 ? null : (await res.json()) as T };
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T | null> {
  return (await apiRaw<T>(path, init)).body;
}

const tagIds = new Map<string, string>();

/** The tag's id, created if it does not exist. */
export async function tagId(name: string): Promise<string | null> {
  const hit = tagIds.get(name);
  if (hit) return hit;
  const found = await api<{ tags: Array<{ id: string; tag: string }> }>(`/tags?search=${encodeURIComponent(name)}`);
  let id = found?.tags.find((t) => t.tag === name)?.id ?? null;
  if (!id) {
    const made = await api<{ tag: { id: string } }>("/tags", { method: "POST", body: JSON.stringify({ tag: { tag: name, tagType: "contact", description: "bestonlineclassroom" } }) });
    id = made?.tag.id ?? null;
  }
  if (id) tagIds.set(name, id);
  return id;
}

/** Creates or updates the contact so a tag can land even before the Zap has made it. With a phone and SMS_TZ_AC_WRITE_ENABLED on, it also writes `sms_tz` (MAR-30) in the same call. */
export async function ensureContact(email: string, firstName: string, phone: string | null): Promise<string | null> {
  const tzField = phone && smsTzWriteEnabled() ? await smsTzFieldId().catch(() => null) : null;
  const fieldValues = tzField ? [{ field: tzField, value: smsTz(phone) }] : [];
  const r = await api<{ contact: { id: string } }>("/contact/sync", { method: "POST", body: JSON.stringify({ contact: { email, firstName, ...(phone ? { phone } : {}), ...(fieldValues.length ? { fieldValues } : {}) } }) });
  return r?.contact.id ?? null;
}

/** The `sms_tz` contact field's perstag (MAR-30): AC's texting automations read it to keep 9 AM to 9 PM recipient-local. */
export const SMS_TZ_PERSTAG = "SMS_TZ";
let smsTzField: string | null = null;

/**
 * The `sms_tz` field's id, created (text, on every list) when missing. ponytail: two instances creating it in the same
 * second could make two fields; it is created once by the backfill before the first registration needs it.
 */
export async function smsTzFieldId(create = true): Promise<string | null> {
  if (smsTzField) return smsTzField;
  for (let offset = 0; ; offset += 100) {
    const r = await api<{ fields: Array<{ id: string; perstag: string }> }>(`/fields?limit=100&offset=${offset}`);
    if (!r) return null;
    const hit = r.fields.find((f) => f.perstag === SMS_TZ_PERSTAG);
    if (hit) return (smsTzField = String(hit.id));
    if (r.fields.length < 100) break;
  }
  if (!create) return null;
  const made = await api<{ field: { id: string } }>("/fields", { method: "POST", body: JSON.stringify({ field: { type: "text", title: "sms_tz", perstag: SMS_TZ_PERSTAG, descript: "Recipient time zone from the phone's area code (bestonlineclassroom); unknown = do not text." } }) });
  const id = made?.field.id ? String(made.field.id) : null;
  if (!id) return null;
  if (!(await api("/fieldRels", { method: "POST", body: JSON.stringify({ fieldRel: { field: id, relid: 0 } }) }))) console.error("[activecampaign] sms_tz field not linked to lists", { field: id });
  return (smsTzField = id);
}

export async function contactId(email: string, client?: AcClient): Promise<string | null> {
  const { body } = await apiRaw<{ contacts: Array<{ id: string; email: string }> }>(`/contacts?email=${encodeURIComponent(email)}`, {}, client);
  // A failed lookup must never trigger a phone fallback.
  const hit = body?.contacts[0];
  if (client && (!Array.isArray(body?.contacts) || body.contacts.length > 1 ||
      (hit && (!hit.id || hit.email.trim().toLowerCase() !== email)))) throw Error("AC lookup failed");
  return hit?.id ?? null;
}

/** AC search also matches other fields. Require one result with the exact phone digits. */
export async function contactIdByPhone(phone: string, client: AcClient): Promise<string | null> {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  const { body } = await apiRaw<{ contacts: { id: string; phone: string }[] }>(`/contacts?search=${encodeURIComponent(phone)}`, {}, client);
  if (!Array.isArray(body?.contacts)) throw Error("AC phone lookup failed");
  const [hit] = body.contacts;
  return body.contacts.length === 1 && hit.phone?.replace(/\D/g, "") === digits ? hit.id : null;
}

/** true when the tag is on the contact afterwards (already there counts). */
export async function tagContact(email: string, tag: string): Promise<boolean> {
  if (!activeCampaignConfigured()) return false;
  const [cid, tid] = await Promise.all([contactId(email), tagId(tag)]);
  if (!cid || !tid) return false;
  return addTag(cid, tid);
}

/** Attaches a tag by ids (the outcome push looks the contact up once per email and reuses it). true when the tag is on the contact afterwards. */
export async function addTag(cid: string, tid: string): Promise<boolean> {
  if (!activeCampaignConfigured()) return false;
  return (await attachTag(cid, tid)) !== "failed";
}

export async function attachTag(cid: string, tid: string, client?: AcClient) {
  const r = await apiRaw<{ contactTag?: { id: string } }>("/contactTags", { method: "POST", body: JSON.stringify({ contactTag: { contact: cid, tag: tid } }) }, client);
  // A repeat answers 422: the tag is there. Any other failure (a second 429, a 5xx, a timeout) is not a landed tag.
  return r.status === 422 ? "already" : r.body?.contactTag ? "tagged" : "failed";
}

/** The contact's tags as tag id → contactTag id (the id a removal needs); null when a call failed. Paged: ActiveCampaign answers 20 a page by default and push contacts carry many tags. */
export async function contactTagIds(cid: string): Promise<Map<string, string> | null> {
  const out = new Map<string, string>();
  for (let offset = 0; ; offset += 100) {
    const r = await api<{ contactTags: Array<{ id: string; tag: string }> }>(`/contacts/${cid}/contactTags?limit=100&offset=${offset}`);
    if (!r) return null;
    for (const t of r.contactTags) out.set(String(t.tag), String(t.id));
    if (r.contactTags.length < 100) return out;
  }
}

/** When the contact last entered this automation (ISO), from ActiveCampaign itself; null when never, undefined when a call failed. Paged: a long-time contact has more than 100 entries. */
export async function lastAutomationEntry(cid: string, automation: string): Promise<string | null | undefined> {
  let latest: string | null = null;
  for (let offset = 0; ; offset += 100) {
    const r = await api<{ contactAutomations: Array<{ automation: string; adddate: string }> }>(`/contacts/${cid}/contactAutomations?limit=100&offset=${offset}`);
    if (!r) return undefined;
    for (const a of r.contactAutomations) if (String(a.automation) === automation && (!latest || a.adddate > latest)) latest = a.adddate;
    if (r.contactAutomations.length < 100) return latest;
  }
}

/** Takes one tag off a contact by its contactTag id. true when it is gone afterwards (already gone counts). */
export async function removeContactTag(contactTagId: string): Promise<boolean> {
  if (!activeCampaignConfigured()) return false;
  const r = await apiRaw<unknown>(`/contactTags/${contactTagId}`, { method: "DELETE" });
  return r.status === 200 || r.status === 204 || r.status === 404;
}

/** The personal watch link's shape and the two fields that hold it (SPEC-friday-unattended.md, E1; `watch.` is the texting domain, SPEC-show-rate-recovery.md). */
export const WATCH = "https://watch.bookmoreshowings.com";
export const PERSONAL_RE = /^https:\/\/watch\.bookmoreshowings\.com\/[abcdefghjkmnpqrstuvwxyz23456789]{12}$/;
export const JOIN_FIELD = "47";
export const REPLAY_FIELD = "49";
/** `ailgr_registered`: the tag every registered contact carries; the sweep's scope. */
export const REGISTERED_TAG_ID = "304";
export const watchLinks = (token: string) => ({ join: `${WATCH}/${token}`, replay: `${WATCH}/replay/${token}` });

/** One paced call for the sweep (the body, or null when the call failed). */
export const acApi = api;
// The live desk distinguishes a duplicate (422) from an exhausted retry (429).
export const acApiWithStatus = apiRaw;

/** Writes the room's two links onto the contact (SPEC-friday-unattended.md, E1) unless the join field already holds a personal link. Called on the `registered` tag from every path (site, Skool, Zapier, guest, the door), so the field no longer depends on the site's Zap, which missed one new contact in five in the week of Oct 20. true when both links are there afterwards. */
export async function setLinks(email: string, token: string): Promise<boolean> {
  if (!activeCampaignConfigured()) return false;
  const cid = await contactId(email);
  if (!cid) return false;
  const have = (await api<{ fieldValues: Array<{ id: string; field: string; value: string }> }>(`/contacts/${cid}/fieldValues`))?.fieldValues ?? [];
  if (have.some((f) => f.field === JOIN_FIELD && PERSONAL_RE.test(f.value))) return true;
  const links = watchLinks(token);
  let ok = true;
  // The join field last: it is the "done" marker, so a failed replay write is retried by the sweep.
  for (const [field, value] of [[REPLAY_FIELD, links.replay], [JOIN_FIELD, links.join]] as const) {
    const existing = have.find((f) => f.field === field);
    const body = JSON.stringify({ fieldValue: { contact: cid, field, value } });
    const r = existing ? await api(`/fieldValues/${existing.id}`, { method: "PUT", body }) : await api("/fieldValues", { method: "POST", body });
    if (!r) ok = false;
  }
  return ok;
}

// A partial update. No lists, tags, other fields or contact profile changes.
export type InvitationField = { field: "122" | "123" | "124" | "125" | "126" | "127" | "128" | "129" | "130"; value: string };
export async function writeInvitationFields(target: { email: string } | { id: string }, fieldValues: InvitationField[]) {
  if (!fieldValues.length) return;
  const byId = "id" in target;
  const result = await acApi<{ contact: { id: string } }>(byId ? "/contacts/" + target.id : "/contact/sync", {
    method: byId ? "PUT" : "POST",
    body: JSON.stringify({ contact: { ...(!byId && target), fieldValues } }),
  });
  if (!result?.contact?.id || (byId && String(result.contact.id) !== target.id)) throw Error("Invitation field write failed");
}
