import { db } from "@/lib/db";
import { buyersByHour, dailyLineDue, dailyNotice, metaPurchasesByHour, missingNotice, PIXEL_ID, PIXEL_WATCH_CHANNEL, settledHour } from "@/lib/pixel-watch";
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
  const q = new URLSearchParams({ aggregation: "event", start_time: String(from.getTime() / 1000), end_time: String(to.getTime() / 1000), access_token: process.env.META_ADS_READ_TOKEN ?? "" });
  const res = await fetch(`https://graph.facebook.com/v21.0/${PIXEL_ID}/stats?${q}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Graph ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return metaPurchasesByHour(body);
}

const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

/**
 * The Purchase pixel watcher (William, Dec 7 via Main), every 30 minutes: the hour that just settled (its end + 30 min
 * of Hyros lag) is checked once, and Meta counting fewer Purchases than our stored buyers posts an alert in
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
    const end = new Date(hour.getTime() + HOUR);
    const [b, m] = await Promise.all([buyers(hour, end), meta(hour, end)]);
    const notice = missingNotice(hour, sum(b), sum(m));
    out.hour = { at: hour.toISOString(), buyers: sum(b), meta: sum(m), alert: Boolean(notice) };
    if (notice && !dry) out.posted = (await postNotice(PIXEL_WATCH_CHANNEL, notice)).ok;
  }

  if (dailyLineDue(now)) {
    const to = new Date(Math.floor((now.getTime() - 30 * 60_000) / HOUR) * HOUR);
    const from = new Date(to.getTime() - 24 * HOUR);
    const [b, m] = await Promise.all([buyers(from, to), meta(from, to)]);
    out.daily = { from: from.toISOString(), buyers: sum(b), meta: sum(m) };
    if (!dry) out.dailyPosted = (await postNotice(PIXEL_WATCH_CHANNEL, dailyNotice(sum(b), sum(m)))).ok;
  }
  return Response.json(out);
}
