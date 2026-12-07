// The Purchase pixel watcher (William, Dec 7 via Main): every kit buyer should reach Meta as a Purchase on the AILG-R
// pixel (Hyros sends it). Each hour is checked once, an hour after it ends (Hyros lag), together with the hour before
// it, so a purchase that Hyros stamps across an hour boundary never reads as missing. Meta counting fewer Purchases than
// we stored buyers in those two hours posts in #leads-webinars. 8 AM Central gets one daily line.
// Pure and tested; the cron route does the reads (purchases table, Graph /{pixel}/stats, read-only).
import type { Notice } from "./slack.ts";

export const PIXEL_ID = "729658831897978";
/** #leads-webinars, where the kit sales post (Brandon is a member). */
export const PIXEL_WATCH_CHANNEL = "C087WRUKNBB";
const HOUR = 3_600_000;
const LAG_MS = 60 * 60_000;
const SLOT_MS = 30 * 60_000;

/** The hour (UTC start) a run checks: the one whose end + 60 min falls in this 30-minute slot, so each hour is checked once. */
export function settledHour(now: Date): Date | null {
  const t = now.getTime() - HOUR - LAG_MS;
  const start = Math.floor(t / HOUR) * HOUR;
  // Runs at :00 and :30: only the run in the first half hour after start + 2h checks it.
  return t - start < SLOT_MS ? new Date(start) : null;
}

/** Graph /{pixel}/stats?aggregation=event → Purchases per hour (UTC start ISO → count). */
export function metaPurchasesByHour(body: unknown): Map<string, number> {
  const out = new Map<string, number>();
  const buckets = (body as { data?: unknown })?.data;
  if (!Array.isArray(buckets)) return out;
  for (const b of buckets as Array<{ start_time?: string; data?: Array<{ value?: string; count?: number }> }>) {
    const at = Date.parse(b.start_time ?? "");
    if (!Number.isFinite(at)) continue;
    const n = (b.data ?? []).filter((x) => x.value === "Purchase").reduce((s, x) => s + (Number(x.count) || 0), 0);
    out.set(new Date(at).toISOString(), (out.get(new Date(at).toISOString()) ?? 0) + n);
  }
  return out;
}

/** The total over the hours [from, to) only, whatever else a map holds. */
export function countIn(m: Map<string, number>, from: Date, to: Date): number {
  let n = 0;
  for (let t = from.getTime(); t < to.getTime(); t += HOUR) n += m.get(new Date(t).toISOString()) ?? 0;
  return n;
}

/** Stored buyers per hour (purchased_at, refunds included: Meta got the Purchase before the refund). */
export function buyersByHour(purchasedAt: Array<string | null>): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of purchasedAt) {
    const t = Date.parse(p ?? "");
    if (!Number.isFinite(t)) continue;
    const key = new Date(Math.floor(t / HOUR) * HOUR).toISOString();
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}

const ct = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(d);

/** The alert for a settled hour (with the hour before), or null when Meta has at least as many Purchases as we have buyers. */
export function missingNotice(hour: Date, buyers: number, meta: number): Notice | null {
  if (meta >= buyers) return null;
  return {
    kind: "alert",
    headline: "Purchase pixel missing",
    numbers: [`${buyers} buyer${buyers === 1 ? "" : "s"}`, `${meta} Meta Purchase${meta === 1 ? "" : "s"}`, `${ct(new Date(hour.getTime() - HOUR))}–${ct(new Date(hour.getTime() + HOUR))} CT`],
    note: "Check Hyros' Meta conversions for pixel 729658831897978; the sale line above says whether the Hyros order failed",
  };
}

/** True in the 8:00–8:29 AM Central run. */
export function dailyLineDue(now: Date): boolean {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return Number(p.hour) === 8 && Number(p.minute) < 30;
}

/** The 8 AM line: the last 24 settled hours, OK or not. */
export function dailyNotice(buyers: number, meta: number, failures: string[] = []): Notice {
  if (failures.length) return { kind: "alert", headline: "Purchase pixel watcher failed", numbers: [`${failures.length} failed run${failures.length === 1 ? "" : "s"}`], note: failures[0].slice(0, 200) };
  return meta >= buyers
    ? { kind: "receipt", headline: "Purchase pixel OK", numbers: [`${buyers} buyer${buyers === 1 ? "" : "s"}`, `${meta} Meta Purchase${meta === 1 ? "" : "s"}`, "last 24h"] }
    : { kind: "alert", headline: "Purchase pixel short in the last 24h", numbers: [`${buyers} buyers`, `${meta} Meta Purchases`, "last 24h"], note: "Check Hyros' Meta conversions for pixel 729658831897978" };
}
