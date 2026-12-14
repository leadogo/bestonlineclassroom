// The shared STOP list (Roezan item 8b, MAR-28): a STOP on either number (Roezan's toll-free number, through Zapier, or
// Katherine's GHL number) lands here, and both senders check it. It only ever blocks texts; nothing here sends one.
// Item 7 (MAR-29): an exact list of soft phrases ("no thanks", "wrong number") counts too, as reason "soft".
import { timingSafeEqual } from "node:crypto";
import { parseCsv } from "./csv.ts";

export const SOURCES = ["roezan", "ghl", "katherine", "manual", "soft"] as const;
export type OptOutSource = (typeof SOURCES)[number];
export type OptOutReason = "stop" | "soft" | "dnd";

/** Equal strings in constant time; an empty secret matches nothing. */
export function secretOk(given: string | null, secret: string): boolean {
  if (!secret || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Who is calling the hook: "katherine" (Bearer REGISTER_SECRET, her CLASSROOM_API_SECRET), "zapier" (x-optout-secret,
 * Roezan's STOP replies), or the status to answer. Zapier calls fail closed with 503 while their secret is unset.
 */
export function authorize(authorization: string | null, optoutSecret: string | null, bearerSecret: string, zapierSecret: string): "katherine" | "zapier" | 401 | 503 {
  if (authorization !== null) return bearerSecret && secretOk(authorization, `Bearer ${bearerSecret}`) ? "katherine" : 401;
  if (optoutSecret === null) return 401;
  if (!zapierSecret) return 503;
  return secretOk(optoutSecret, zapierSecret) ? "zapier" : 401;
}

/** A US/Canada number as +1XXXXXXXXXX, or null (another country, too short, an impossible area code or exchange). */
export function toE164(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw).trim();
  if (s.startsWith("+") && !s.startsWith("+1")) return null;
  let d = s.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? `+1${d}` : null;
}

/** Only the last four digits, for logs and the admin list. */
export const last4 = (e164: string) => `…${e164.slice(-4)}`;

// The carrier keywords: the WHOLE message must be one of these (after case, spaces and punctuation are folded).
const HARD = new Set(["stop", "stopall", "stop all", "unsubscribe", "cancel", "end", "quit", "revoke", "optout", "opt out"]);
// ponytail: exact phrases only (Reed: "stop by my office" must never mute a buyer); add a phrase when replies show one.
const SOFT = new Set([
  "no thanks", "no thank you", "not interested", "im not interested", "remove me", "please remove me", "remove me from your list",
  "take me off", "take me off your list", "take me off the list", "dont text me", "do not text me", "stop texting me",
  "please stop texting me", "wrong number", "emails only", "email only", "unsubscribe me",
]);

const fold = (text: string) => text.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9 ]+/g, (m) => (m.includes("-") ? "" : " ")).replace(/\s+/g, " ").trim();

/** "stop" for a carrier keyword, "soft" for a listed phrase, null for anything else (a normal reply). */
export function classify(text: unknown): "stop" | "soft" | null {
  if (typeof text !== "string") return null;
  const t = fold(text);
  if (HARD.has(t)) return "stop";
  if (SOFT.has(t)) return "soft";
  return null;
}

export type OptOutReport = { phone: string; source: OptOutSource; reason: OptOutReason; keyword: string | null; at: string };

/**
 * The hook's body, checked. `trusted` is a Bearer (Katherine) caller: her GHL DND has no message, so a trusted report
 * without any text counts as an opt-out ("dnd"). A Zapier (Roezan) report must carry the reply itself.
 * Returns { error } (422), { ignored } (a normal reply: no row), or the report.
 */
export function parseReport(body: Record<string, unknown>, trusted: boolean): { error: string } | { ignored: true } | OptOutReport {
  const phone = toE164(body.phone);
  if (!phone) return { error: "phone must be a US or Canada number" };
  const source = String(body.source ?? "").toLowerCase() as OptOutSource;
  if (!SOURCES.includes(source)) return { error: `source must be one of ${SOURCES.join(", ")}` };
  const message = typeof body.message === "string" ? body.message : "";
  const kw = typeof body.keyword === "string" ? body.keyword : "";
  // Both fields count and the stronger wins ("Stop please" + keyword STOP is a STOP).
  const [m, k] = [classify(message), classify(kw)];
  // Roezan's Zapier trigger "Contact Opted Out" (Reed, Dec 13) carries no reply text: event=opted_out is the opt-out itself.
  const optedOutEvent = String(body.event ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_") === "opted_out";
  let reason: OptOutReason | null = optedOutEvent || m === "stop" || k === "stop" ? "stop" : (m ?? k);
  // Katherine's GHL DND carries no reply text (or a keyword like "DND"): from her, no message means an opt-out.
  if (!reason && trusted && !message.trim()) reason = "dnd";
  if (!reason) return { ignored: true };
  const atMs = typeof body.at === "string" || typeof body.at === "number" ? new Date(body.at).getTime() : NaN;
  const at = Number.isFinite(atMs) && atMs <= Date.now() + 60_000 ? new Date(atMs).toISOString() : new Date().toISOString();
  // Only a carrier keyword is stored: free text from a reply never is.
  const keyword = m === "stop" ? message : k === "stop" ? kw : null;
  return { phone, source, reason, keyword: keyword ? fold(keyword).toUpperCase() : null, at };
}

/**
 * What a report changes on an existing row (idempotent). A stronger reason wins: a STOP (or DND) after a soft "no thanks"
 * becomes a STOP, never the other way; a report after a manual clear opts them out again with its own reason.
 */
export function mergeReport(had: { reason: OptOutReason | null; cleared_at: string | null }, r: OptOutReport, now: string) {
  const reason: OptOutReason = had.cleared_at || !had.reason || (had.reason === "soft" && r.reason !== "soft") ? r.reason : had.reason;
  return { reason, ...(reason === r.reason ? { source: r.source, keyword: r.keyword } : {}), last_seen_at: now, cleared_at: null };
}

/** The feeds' `sms_opt_out` for one phone: undefined (field left out) when the list could not be read. */
export const flagLookup = (set: Set<string> | null) => (phone: string | null): boolean | undefined => (set ? set.has(toE164(phone) ?? "") : undefined);

/** ActiveCampaign's tag (SMS_OPTOUT_AC_TAG_ENABLED, OFF by default: AC automations filter on it once Theo stages them). */
export const AC_TAG = "sms-opt-out";
export const acTagEnabled = (env: string | undefined = process.env.SMS_OPTOUT_AC_TAG_ENABLED) => env === "1" || env === "true";

export type AcDeps = { byEmail: (email: string) => Promise<string | null>; byPhone: (e164: string) => Promise<string | null>; tag: (contactId: string) => Promise<boolean> };

/** Tags the AC contact(s) behind an opt-out: by each known registrant email, else by phone. true when at least one tag landed. Never calls AC while the switch is OFF. */
export async function tagOptOut(phone: string, emails: string[], enabled: boolean, ac: AcDeps): Promise<boolean> {
  if (!enabled) return false;
  const ids = new Set<string>();
  for (const e of emails) {
    const id = await ac.byEmail(e);
    if (id) ids.add(id);
  }
  if (!ids.size) {
    const id = await ac.byPhone(phone);
    if (id) ids.add(id);
  }
  let ok = false;
  for (const id of ids) if (await ac.tag(id)) ok = true;
  return ok;
}

/**
 * Roezan's opt-out export (Reed, Dec 13: carrier-handled STOPs on the toll-free line; there is no Roezan API, so this
 * CSV is the only way in). Columns: First Name, Last Name, Email, Phone, Opted In, Opt In Method, Created At, Opted Out At.
 * Rows keyed by phone (first seen = Opted Out At, else Created At, read as UTC); bad phones are counted, not kept.
 * Names and emails are never carried into the table.
 */
export function roezanExportRows(text: string): { rows: Array<{ phone_e164: string; source: "roezan"; reason: "stop"; first_seen_at: string }>; badPhone: number; duplicates: number } {
  const [header, ...lines] = parseCsv(text);
  const col = (name: string) => header?.findIndex((h) => h.trim().toLowerCase() === name) ?? -1;
  const [phoneAt, outAt, createdAt] = [col("phone"), col("opted out at"), col("created at")];
  if (phoneAt < 0) throw new Error("no Phone column");
  const when = (v: string | undefined) => {
    const ms = v?.trim() ? Date.parse(`${v.trim().replace(" ", "T")}Z`) : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };
  const byPhone = new Map<string, string>();
  let badPhone = 0, duplicates = 0;
  for (const l of lines) {
    if (l.every((c) => !c.trim())) continue;
    const phone = toE164(l[phoneAt]);
    if (!phone) { badPhone++; continue; }
    const at = when(l[outAt]) ?? when(l[createdAt]) ?? new Date().toISOString();
    const had = byPhone.get(phone);
    if (had) duplicates++;
    if (!had || at < had) byPhone.set(phone, at);
  }
  return { rows: [...byPhone].map(([phone_e164, first_seen_at]) => ({ phone_e164, source: "roezan", reason: "stop", first_seen_at })), badPhone, duplicates };
}

/**
 * The push to Roezan (Reed, Dec 13): a Katherine/GHL/manual opt-out goes to a Zapier catch hook whose Zap runs Roezan's
 * "Opt Out Contact" (by phone; Roezan has no API). Behind SMS_OPTOUT_ROEZAN_PUSH_ENABLED (OFF by default) and
 * SMS_OPTOUT_ROEZAN_PUSH_URL (unset = no push). Rows that came from Roezan never go back (no loop).
 * true when the hook accepted it.
 */
export async function pushToRoezan(
  row: { phone_e164: string; source: string; reason: OptOutReason | null },
  enabled: boolean,
  url: string,
  post: (url: string, body: string) => Promise<boolean>,
): Promise<boolean> {
  if (!enabled || !url || row.source === "roezan") return false;
  return post(url, JSON.stringify({ phone: row.phone_e164, source: row.source, reason: row.reason }));
}
export const roezanPushEnabled = (env: string | undefined = process.env.SMS_OPTOUT_ROEZAN_PUSH_ENABLED) => env === "1" || env === "true";
