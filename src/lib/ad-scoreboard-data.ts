// The ad scoreboard's reads (LOG-23): sign-ups and bookings from the classroom, spend from Meta. Read only.
// META_ADS_READ_TOKEN is Leadogo's system-user token, which can also write: this file only ever GETs insights.
import { LIVE_SLUG_FILTER } from "./events.ts";
import { db, pageAll } from "./db.ts";
import { AD_TZ, insightsNext, scoreboard, WINDOWS, windowDays, type BookingRow, type RegistrantRow, type ScoreRow, type SpendRow, type WindowKey } from "./ad-scoreboard.ts";

const ACCOUNT = "588004036091285";
const PATH = `/v21.0/act_${ACCOUNT}/insights`;
const TTL = 15 * 60_000; // the account is rate-limited (code 17)

// ponytail: per-instance cache; a cold instance reads Meta once more. Move to Runtime Cache if code 17 comes back.
const cache = new Map<string, { at: number; rows: SpendRow[] }>();

type Insight = { ad_name?: string; spend?: string };

/** Spend per ad name for the days, or null with why. A stale copy beats nothing when Meta says no. */
export async function loadSpend(since: string, until: string, nowMs = Date.now()): Promise<{ rows: SpendRow[] | null; note: string | null; readAt: number | null }> {
  const key = `${since}|${until}`;
  const hit = cache.get(key);
  if (hit && nowMs - hit.at < TTL) return { rows: hit.rows, note: null, readAt: hit.at };
  const stale = (why: string) => (hit ? { rows: hit.rows, note: `${why}; showing spend from ${Math.round((nowMs - hit.at) / 60_000)} min ago`, readAt: hit.at } : { rows: null, note: why, readAt: null });
  try {
    const token = process.env.META_ADS_READ_TOKEN;
    if (!token) return stale("Meta spend not connected: META_ADS_READ_TOKEN is not set");
    const rows: SpendRow[] = [];
    let next: string | null = `https://graph.facebook.com${PATH}?${new URLSearchParams({ access_token: token, level: "ad", fields: "ad_name,spend", time_range: JSON.stringify({ since, until }), limit: "500" })}`;
    while (next) {
      const j = (await (await fetch(next, { method: "GET", cache: "no-store" })).json()) as { data?: Insight[]; paging?: { next?: string }; error?: { message: string; code?: number } };
      if (j.error) return stale(`Meta spend unavailable: ${j.error.code === 17 ? "rate limited, try again in a few minutes" : j.error.message}`);
      for (const d of j.data ?? []) if (d.ad_name) rows.push({ ad: d.ad_name, spend: Number(d.spend ?? 0) });
      next = insightsNext(j.paging?.next, PATH);
    }
    cache.set(key, { at: nowMs, rows });
    return { rows, note: null, readAt: nowMs };
  } catch (e) {
    return stale(`Meta spend unavailable: ${(e as Error).message}`);
  }
}

export type Scoreboard = { window: WindowKey; since: string; until: string; tz: string; rows: ScoreRow[]; spendNote: string | null; spendReadAt: number | null };

// Filter before paging so an earlier Zoom signup cannot take first-touch credit.
export function scoreboardRegistrants(client: ReturnType<typeof db>, from: string) {
  return pageAll<RegistrantRow>((a, b) => client.from("registrants")
    .select("id, email_hash, created_at, ad:attribution->>utm_content, event:events!inner(slug)").eq("silent", false)
    .not("event.slug", "in", LIVE_SLUG_FILTER)
    .gte("created_at", from).is("blocked_at", null).not("source", "in", "(test,guest)")
    .order("created_at").order("id").range(a, b));
}

export async function loadScoreboard(window: WindowKey, nowMs = Date.now()): Promise<Scoreboard> {
  const { since, until } = windowDays(window, nowMs);
  // A day of slack on the cut; scoreboard() trims to the window's Edmonton days.
  const from = new Date(nowMs - (WINDOWS[window] + 1) * 86_400_000).toISOString();
  const [registrants, bookings, spend] = await Promise.all([
    scoreboardRegistrants(db(), from),
    // A booking is always made after its sign-up, so the same cut finds every booking a window's sign-up holds.
    pageAll<BookingRow>((a, b) => db().from("bookings").select("registrant_id, status").gte("created_at", from).not("registrant_id", "is", null).order("id").range(a, b)),
    loadSpend(since, until, nowMs),
  ]);
  return { window, since, until, tz: AD_TZ, rows: scoreboard({ spend: spend.rows, registrants, bookings, since }), spendNote: spend.note, spendReadAt: spend.readAt };
}
