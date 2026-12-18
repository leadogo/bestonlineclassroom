import { db } from "@/lib/db";
import { PIXEL_ID, PIXEL_WATCH_CHANNEL, runWatch, type KitSaleRow } from "@/lib/pixel-watch";
import { postNotice } from "@/lib/slack";

export const dynamic = "force-dynamic";

/** Paid, unrefunded kit purchases with purchased_at in [from, to), with the registrant's name and email. */
async function sales(from: Date, to: Date): Promise<KitSaleRow[]> {
  const r = await db().from("purchases").select("payment_id, purchased_at, registrants(first_name, email)").eq("status", "succeeded").eq("source", "whop").is("refunded_at", null).gte("purchased_at", from.toISOString()).lt("purchased_at", to.toISOString());
  if (r.error) throw r.error;
  return (r.data ?? []).map((x) => {
    const reg = (Array.isArray(x.registrants) ? x.registrants[0] : x.registrants) as { first_name?: string | null; email?: string | null } | null;
    return { paymentId: String(x.payment_id), purchasedAt: Date.parse(String(x.purchased_at)), firstName: reg?.first_name ?? null, email: reg?.email ?? null };
  });
}

/** The newest 250 Hyros sales (read-only; HYROS_API_KEY). */
async function hyros(): Promise<unknown> {
  const res = await fetch("https://api.hyros.com/v1/api/v1.0/sales?pageSize=250", { headers: { "API-Key": process.env.HYROS_API_KEY ?? "" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Hyros ${res.status}`);
  return body;
}

/** Meta's Purchases on the pixel by source (SERVER / BROWSER) per hour in [from, to): Graph stats, read-only. */
async function meta(from: Date, to: Date): Promise<unknown> {
  const token = process.env.META_ADS_READ_TOKEN;
  if (!token) throw new Error("META_ADS_READ_TOKEN not set");
  const q = new URLSearchParams({ aggregation: "event_source", event: "Purchase", start_time: String(from.getTime() / 1000), end_time: String(to.getTime() / 1000), limit: "100", access_token: token });
  const res = await fetch(`https://graph.facebook.com/v21.0/${PIXEL_ID}/stats?${q}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Graph ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body;
}

// Failed runs are kept for the next 8 AM line (best effort: one warm instance), so a dead key never goes quiet.
const failures: string[] = [];

/**
 * The Purchase watcher v2 (MAR-14), every 30 minutes: each kit sale is checked in Hyros once (30–60 minutes after it),
 * each hour's Meta server Purchases are checked against Hyros 3 hours after the hour, and the 8:00 AM Central run posts
 * the last 24 hours. Alerts go to #leads-webinars as Brandon. `?dry=1` posts nothing (and `&at=<ISO>` replays a past
 * moment). Read-only to Meta and Hyros.
 */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(request.url).searchParams;
  const dry = q.get("dry") === "1";
  // `?at=<ISO time>` replays the run as of that moment, dry runs only (checking a past slot or hour).
  const at = dry && q.get("at") ? Date.parse(q.get("at") as string) : NaN;
  const out = await runWatch(Number.isFinite(at) ? new Date(at) : new Date(), {
    hyrosKey: process.env.HYROS_API_KEY || null,
    hyros, meta, sales,
    post: (n) => postNotice(PIXEL_WATCH_CHANNEL, n).then((r) => r.ok),
    failures: dry ? [] : failures, // a dry run or replay never feeds the real 8 AM line
  }, dry);
  return Response.json(out, { status: (out.errors as string[]).length ? 500 : 200 });
}
