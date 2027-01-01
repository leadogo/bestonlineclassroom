// The take rate for the #leads-webinars sale line (William, Dec 7): for the buyer's workshop session, how many of its
// opt-ins bought, and the same across the whole Eastern day. Buyers = paid, unrefunded kit purchases.
import { db } from "./db.ts";
import { partsInTz, zoned } from "./tz.ts";

export type SaleStats = { session_date: string | null; session_buyers: number; session_optins: number; day: string; day_buyers: number; day_optins: number };

/** The Eastern calendar day of `now` as [start, end) in UTC, and its YYYY-MM-DD. */
export function easternDay(now: Date): { day: string; start: Date; end: Date } {
  const p = partsInTz(now, "America/New_York");
  const start = zoned(p.year, p.month, p.day, 0, 0, "America/New_York");
  const end = zoned(p.year, p.month, p.day + 1, 0, 0, "America/New_York"); // 23 or 25 hours on DST days
  const pad = (n: number) => String(n).padStart(2, "0");
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, start, end };
}

/** Counts for the line; null on any read failure (the sale still posts, without the line). */
export async function saleStats(eventId: string, sessionDate: string | null, now = new Date()): Promise<SaleStats | null> {
  const { day, start, end } = easternDay(now);
  const optins = () => db().from("registrants").select("id", { count: "exact", head: true }).eq("silent", false).eq("event_id", eventId);
  const buyers = () => db().from("purchases").select("id, registrants!inner(event_id, session_date)", { count: "exact", head: true }).eq("status", "succeeded").eq("source", "whop").is("refunded_at", null).eq("registrants.event_id", eventId);
  const [so, sb, dO, dB] = await Promise.all([
    sessionDate ? optins().eq("session_date", sessionDate) : Promise.resolve({ count: 0, error: null }),
    sessionDate ? buyers().eq("registrants.session_date", sessionDate) : Promise.resolve({ count: 0, error: null }),
    optins().gte("created_at", start.toISOString()).lt("created_at", end.toISOString()),
    buyers().gte("purchased_at", start.toISOString()).lt("purchased_at", end.toISOString()),
  ]);
  if (so.error || sb.error || dO.error || dB.error) return null;
  return { session_date: sessionDate, session_buyers: sb.count ?? 0, session_optins: so.count ?? 0, day, day_buyers: dB.count ?? 0, day_optins: dO.count ?? 0 };
}
