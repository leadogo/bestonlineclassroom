// The Purchase watcher v2 (MAR-14, William Dec 9 via Main; spec briefs/bridge/purchase-signal-spec.md). Hyros sends the
// kit Purchase to Meta, so the real check is in Hyros: every kit sale should have exactly one Hyros order (orderId = the
// Whop payment id) tied to an ad. Each 30-minute run checks the sales that are 30–60 minutes old once, and posts in
// #leads-webinars when one isn't. Meta is checked per hour, 3 hours after the hour ends (Meta's lag), against the Hyros
// sales tied to an ad in that hour (all products, which is what Hyros forwards), using Meta's SERVER Purchases only so
// browser fires don't pad the count. 8 AM Central gets one daily line. Pure and tested: the route passes the reads in.
import type { Notice } from "./slack.ts";

export const PIXEL_ID = "729658831897978";
/** #leads-webinars, where the kit sales post (Brandon is a member). */
export const PIXEL_WATCH_CHANNEL = "C087WRUKNBB";
/** Sales before this are ignored (William, Dec 9: no Hyros clean-up of the Dec 7 leftovers). */
export const WATCH_FROM = Date.UTC(2026, 11, 8);
const HOUR = 3_600_000;
const SLOT_MS = 30 * 60_000;
const META_LAG_MS = 3 * HOUR;

/** The 30-minute window of sales a run checks: the one that ended 30–60 minutes ago, so each sale is checked exactly once. */
export function saleSlot(now: Date): { from: Date; to: Date } {
  const start = Math.floor((now.getTime() - 2 * SLOT_MS) / SLOT_MS) * SLOT_MS;
  return { from: new Date(start), to: new Date(start + SLOT_MS) };
}

/** The hour (UTC start) whose Meta count a run checks: 3 hours after it ends, by the first run in that half hour. */
export function settledHour(now: Date): Date | null {
  const t = now.getTime() - HOUR - META_LAG_MS;
  const start = Math.floor(t / HOUR) * HOUR;
  return t - start < SLOT_MS ? new Date(start) : null;
}

export type HyrosSale = { orderId: string; at: number; ad: string | null; email: string };

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
/** Hyros' creationDate, "Thu Dec 10 01:28:57 UTC 2026"; ISO strings too. NaN when it's neither. */
export function hyrosTime(s: unknown): number {
  const m = /^\w{3} (\w{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) UTC (\d{4})$/.exec(String(s ?? "").trim());
  if (m && m[1] in MONTHS) return Date.UTC(Number(m[6]), MONTHS[m[1]], Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  return Date.parse(String(s ?? ""));
}

/** GET /api/v1.0/sales → sales, or null when Hyros answered with an error (it can say result "ERROR" with HTTP 200). */
export function parseHyrosSales(body: unknown): HyrosSale[] | null {
  const b = body as { result?: unknown } | null;
  if (!b || !Array.isArray(b.result)) return null;
  const out: HyrosSale[] = [];
  for (const x of b.result as Array<Record<string, unknown>>) {
    const at = hyrosTime(x.creationDate);
    if (typeof x.orderId !== "string" || !Number.isFinite(at)) continue;
    const ls = (x.lastSource ?? {}) as { sourceLinkAd?: { name?: unknown } | null };
    const ad = ls.sourceLinkAd && typeof ls.sourceLinkAd.name === "string" ? ls.sourceLinkAd.name : null;
    out.push({ orderId: x.orderId, at, ad, email: String((x.lead as { email?: unknown } | undefined)?.email ?? "").trim().toLowerCase() });
  }
  return out;
}

export type Verdict = "ok" | "no_order" | "duplicate" | "no_ad";

/** One kit sale against Hyros: its orders are the native one (orderId = payment id) and any old `frea-kit-` one. */
export function classifySale(paymentId: string, registrantEmail: string | null, sales: HyrosSale[]): { verdict: Verdict; otherEmail: boolean } {
  const orders = sales.filter((s) => s.orderId === paymentId || s.orderId === `frea-kit-${paymentId}`);
  const mine = (registrantEmail ?? "").trim().toLowerCase();
  const otherEmail = orders.length > 0 && Boolean(mine) && orders.some((o) => o.email && o.email !== mine);
  if (!orders.length) return { verdict: "no_order", otherEmail: false };
  if (orders.length > 1) return { verdict: "duplicate", otherEmail };
  return { verdict: orders[0].ad ? "ok" : "no_ad", otherEmail };
}

const REASON: Record<Exclude<Verdict, "ok">, string> = { no_order: "no Hyros order", duplicate: "more than one Hyros order", no_ad: "Hyros order not tied to an ad" };

/** The alert for a kit sale Hyros won't send to Meta properly; null when it's fine (other email alone is not an alert). */
export function saleNotice(s: { firstName: string | null; email: string | null; paymentId: string; verdict: Verdict; otherEmail: boolean }): Notice | null {
  if (s.verdict === "ok") return null;
  return {
    kind: "alert",
    headline: "Kit sale not tied to an ad in Hyros",
    numbers: [s.firstName?.trim() || "Someone", s.email || "no email", REASON[s.verdict] + (s.otherEmail ? " (paid with another email)" : "")],
    note: `Payment ${s.paymentId}: Meta won't get this Purchase credited to an ad`,
  };
}

/** Hyros sales tied to an ad whose time is in [from, to): what Hyros should forward to Meta, all products. */
export function expectedFromHyros(sales: HyrosSale[], from: Date, to: Date): number {
  return sales.filter((s) => s.ad && s.at >= from.getTime() && s.at < to.getTime()).length;
}

/** Graph /{pixel}/stats?aggregation=event_source&event=Purchase → SERVER and BROWSER Purchases per hour (UTC start ISO). */
export function purchasesBySource(body: unknown): { server: Map<string, number>; browser: Map<string, number> } {
  const server = new Map<string, number>(), browser = new Map<string, number>();
  const buckets = (body as { data?: unknown })?.data;
  if (Array.isArray(buckets)) {
    for (const b of buckets as Array<{ start_time?: string; data?: Array<{ value?: string; count?: number }> }>) {
      const at = Date.parse(b.start_time ?? "");
      if (!Number.isFinite(at)) continue;
      const key = new Date(at).toISOString();
      for (const x of b.data ?? []) {
        const m = x.value === "SERVER" ? server : x.value === "BROWSER" ? browser : null;
        if (m) m.set(key, (m.get(key) ?? 0) + (Number(x.count) || 0));
      }
    }
  }
  return { server, browser };
}

/** The total over the hours [from, to) only, whatever else a map holds. */
export function countIn(m: Map<string, number>, from: Date, to: Date): number {
  let n = 0;
  for (let t = from.getTime(); t < to.getTime(); t += HOUR) n += m.get(new Date(t).toISOString()) ?? 0;
  return n;
}

const ct = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(d);

/** The hourly alert, or null when Meta's server Purchases cover what Hyros should have sent. */
export function metaShortNotice(hour: Date, expected: number, got: number): Notice | null {
  if (got >= expected) return null;
  return {
    kind: "alert",
    headline: "Meta short on Purchases",
    numbers: [`${expected} expected from Hyros`, `${got} received`, `${ct(hour)}–${ct(new Date(hour.getTime() + HOUR))} CT`],
    note: "Hyros sales tied to an ad vs Meta's server Purchases on pixel 729658831897978, 3 hours after the hour",
  };
}

/** True in the 8:00–8:29 AM Central run. */
export function dailyLineDue(now: Date): boolean {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return Number(p.hour) === 8 && Number(p.minute) < 30;
}

export type Daily = { kitSales: number; onceWithAd: number; otherEmail: number; metaGot: number; metaExpected: number; browser: number; failures: string[]; hyrosOff: boolean };

/** The 8 AM line: the last 24 hours, OK or not. */
export function dailyNotice(d: Daily): Notice {
  const short = d.onceWithAd < d.kitSales || d.metaGot < d.metaExpected;
  const bad = short || d.failures.length > 0 || d.hyrosOff;
  return {
    kind: bad ? "alert" : "receipt",
    headline: d.failures.length ? "Purchase watcher failed runs" : d.hyrosOff ? "Purchase watcher can't read Hyros" : short ? "Purchase signal short in the last 24h" : "Purchase signal OK",
    numbers: [`Kit sales 24h: ${d.kitSales} · once in Hyros + ad: ${d.onceWithAd} · other email: ${d.otherEmail}`, `Meta got ${d.metaGot} of ${d.metaExpected} expected (all products)`, `browser Purchases: ${d.browser}`],
    note: d.failures.length ? `${d.failures.length} failed run${d.failures.length === 1 ? "" : "s"}: ${d.failures[0].slice(0, 160)}` : d.hyrosOff ? "HYROS_API_KEY is not set, so the per-sale check is off" : null,
  };
}

export type KitSaleRow = { paymentId: string; purchasedAt: number; firstName: string | null; email: string | null };
export type WatchDeps = {
  hyrosKey: string | null;
  /** GET /api/v1.0/sales (newest 250): the parsed JSON body; throws on network/HTTP failure. */
  hyros: () => Promise<unknown>;
  /** Graph stats aggregation=event_source&event=Purchase over [from, to): the parsed body; throws on failure. */
  meta: (from: Date, to: Date) => Promise<unknown>;
  /** Paid, unrefunded kit purchases with purchased_at in [from, to). */
  sales: (from: Date, to: Date) => Promise<KitSaleRow[]>;
  post: (n: Notice) => Promise<boolean>;
  failures: string[];
};

/**
 * One run. Each part fails on its own: when Hyros can't be read, the per-sale and hourly checks are skipped (there is
 * nothing to compare against), the failure is recorded, and the 8 AM line still reads Meta and reports it.
 */
export async function runWatch(now: Date, deps: WatchDeps, dry = false): Promise<Record<string, unknown>> {
  const errors: string[] = [];
  const out: Record<string, unknown> = { dry, errors };
  const fail = (part: string, err: unknown) => { const m = `${now.toISOString()} ${part}: ${String(err)}`; deps.failures.push(m); errors.push(m); };
  const post = async (n: Notice | null) => (n && !dry ? deps.post(n) : false);

  let hyros: HyrosSale[] | null = null;
  if (deps.hyrosKey) {
    try {
      hyros = parseHyrosSales(await deps.hyros());
      if (!hyros) throw new Error("Hyros answered with an error");
      // An empty page (a key on the wrong account) would make every sale "no order": one failure, not a flood of alerts.
      if (!hyros.length) throw new Error("Hyros returned no sales");
    } catch (err) { hyros = null; fail("hyros", err); }
  }

  // A. Each kit sale that is 30–60 minutes old, once.
  if (hyros) {
    const { from, to } = saleSlot(now);
    try {
      const rows = (await deps.sales(from, to)).filter((r) => r.purchasedAt >= WATCH_FROM);
      out.sales = [];
      for (const r of rows) {
        const c = classifySale(r.paymentId, r.email, hyros);
        (out.sales as unknown[]).push({ payment: r.paymentId, ...c });
        const n = saleNotice({ ...r, ...c });
        if (n) await post(n);
      }
    } catch (err) { fail("sales", err); }
  }

  // B. Meta's server Purchases for the hour that ended 3 hours ago, against Hyros sales tied to an ad.
  const hour = settledHour(now);
  if (hour && hyros) {
    const end = new Date(hour.getTime() + HOUR);
    try {
      const { server } = purchasesBySource(await deps.meta(hour, end));
      const expected = expectedFromHyros(hyros, hour, end), got = countIn(server, hour, end);
      out.hour = { at: hour.toISOString(), expected, got };
      await post(metaShortNotice(hour, expected, got));
    } catch (err) { fail("meta", err); }
  }

  // C. The 8 AM line over the last 24 hours that Meta has settled.
  // ponytail: Hyros' newest 250 sales cover the 24 h (about 10 a day across all products); page with nextPageId past ~200/day.
  if (dailyLineDue(now)) {
    const to = new Date(Math.floor((now.getTime() - META_LAG_MS) / HOUR) * HOUR), from = new Date(to.getTime() - 24 * HOUR);
    const d: Daily = { kitSales: 0, onceWithAd: 0, otherEmail: 0, metaGot: 0, metaExpected: 0, browser: 0, failures: [...deps.failures], hyrosOff: !deps.hyrosKey };
    try {
      const rows = (await deps.sales(from, to)).filter((r) => r.purchasedAt >= WATCH_FROM);
      d.kitSales = rows.length;
      if (hyros) for (const r of rows) { const c = classifySale(r.paymentId, r.email, hyros); if (c.verdict === "ok") d.onceWithAd++; if (c.otherEmail) d.otherEmail++; }
      if (hyros) d.metaExpected = expectedFromHyros(hyros, from, to);
      const { server, browser } = purchasesBySource(await deps.meta(from, to));
      d.metaGot = countIn(server, from, to);
      d.browser = countIn(browser, from, to);
    } catch (err) { d.failures.push(`${now.toISOString()} daily: ${String(err)}`); }
    out.daily = d;
    if (!dry) { out.dailyPosted = await deps.post(dailyNotice(d)); deps.failures.length = 0; }
  }
  return out;
}
