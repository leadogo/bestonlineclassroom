import { db } from "@/lib/db";
import { buyersByHour, countIn, dailyLineDue, dailyNotice, metaPurchasesByHour, missingNotice, PIXEL_ID, PIXEL_WATCH_CHANNEL, settledHour } from "@/lib/pixel-watch";
import { postNotice } from "@/lib/slack";

export const dynamic = "force-dynamic";

const HOUR = 3_600_000;

/** Stored kit buyers per hour in [from, to). */
async function buyers(from: Date, to: Date): Promise<Map<string, number>> {
  const r = await db().from("purchases").select("purchased_at").gte("purchased_at", from.toISOString()).lt("purchased_at", to.toISOString());
  if (r.error) throw r.error;
  return buyersByHour((r.data ?? []).map((x) => x.purchased_at as string | null));
}

/** Meta's Purchases per hour on the pixel in [from, to): Graph stats, read-only (META_ADS_READ_TOKEN). */
async function meta(from: Date, to: Date): Promise<Map<string, number>> {
  const q = new URLSearchParams({ aggregation: "event", start_time: String(from.getTime() / 1000), end_time: String(to.getTime() / 1000), limit: "100", access_token: process.env.META_ADS_READ_TOKEN ?? "" });
  const res = await fetch(`https://graph.facebook.com/v21.0/${PIXEL_ID}/stats?${q}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Graph ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return metaPurchasesByHour(body);
}

// A failed run is kept for the next 8 AM line (best effort: one warm instance), so a dead token never goes quiet.
const failures: string[] = [];

/**
 * The Purchase pixel watcher (William, Dec 7 via Main), every 30 minutes: each hour is checked once, an hour after it
 * ends, with the hour before it, and Meta counting fewer Purchases than our stored buyers posts an alert in
 * #leads-webinars as Brandon. The 8:00 AM Central run also posts the last 24 hours, OK or not. `?dry=1` posts nothing.
 */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!process.env.META_ADS_READ_TOKEN) return Response.json({ error: "META_ADS_READ_TOKEN not set" }, { status: 503 });
  const dry = new URL(request.url).searchParams.get("dry") === "1";
  const now = new Date();
  const out: Record<string, unknown> = { dry };

  const hour = settledHour(now);
  if (hour) {
    const from = new Date(hour.getTime() - HOUR);
    const to = new Date(hour.getTime() + HOUR);
    try {
      const [b, m] = await Promise.all([buyers(from, to), meta(from, to)]);
      const nb = countIn(b, from, to), nm = countIn(m, from, to);
      const notice = missingNotice(hour, nb, nm);
      out.hours = { from: from.toISOString(), buyers: nb, meta: nm, alert: Boolean(notice) };
      if (notice && !dry) out.posted = (await postNotice(PIXEL_WATCH_CHANNEL, notice)).ok;
    } catch (err) {
      console.error("[pixel-watch] hourly check failed", { err: String(err) });
      failures.push(`${now.toISOString()}: ${String(err)}`);
      out.error = String(err);
    }
  }

  if (dailyLineDue(now)) {
    const to = new Date(Math.floor((now.getTime() - 60 * 60_000) / HOUR) * HOUR);
    const from = new Date(to.getTime() - 24 * HOUR);
    let nb = 0, nm = 0;
    try {
      const [b, m] = await Promise.all([buyers(from, to), meta(from, to)]);
      nb = countIn(b, from, to);
      nm = countIn(m, from, to);
    } catch (err) {
      failures.push(`${now.toISOString()}: ${String(err)}`);
    }
    out.daily = { from: from.toISOString(), buyers: nb, meta: nm, failures: failures.length };
    if (!dry) {
      out.dailyPosted = (await postNotice(PIXEL_WATCH_CHANNEL, dailyNotice(nb, nm, failures))).ok;
      failures.length = 0;
    }
  }
  return Response.json(out, { status: out.error ? 500 : 200 });
}
