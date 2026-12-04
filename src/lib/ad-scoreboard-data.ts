// The ad scoreboard's reads (LOG-23): sign-ups and bookings from the classroom, spend from Meta. Read only. Meta's
// token is Leadogo's (account_integrations, through the LEADOGO_SUPABASE_* this app already holds), never stored here.
import { db, pageAll } from "./db.ts";
import { AD_TZ, scoreboard, WINDOWS, windowDays, type BookingRow, type RegistrantRow, type ScoreRow, type SpendRow, type WindowKey } from "./ad-scoreboard.ts";

const ACCOUNT = "588004036091285";
const GRAPH = "https://graph.facebook.com/v21.0";
const TTL = 15 * 60_000; // the account is rate-limited (code 17)

// ponytail: per-instance cache; a cold instance reads Meta once more. Move to Runtime Cache if code 17 comes back.
const cache = new Map<string, { at: number; rows: SpendRow[] }>();

async function metaToken(): Promise<string | null> {
  const url = process.env.LEADOGO_SUPABASE_URL, key = process.env.LEADOGO_SUPABASE_KEY;
  if (!url || !key) return null;
  const res = await fetch(`${url}/rest/v1/account_integrations?select=facebook_access_token&facebook_ad_account_id=eq.${ACCOUNT}`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, cache: "no-store" });
  if (!res.ok) return null;
  const [row] = (await res.json()) as Array<{ facebook_access_token: string | null }>;
  return row?.facebook_access_token || null;
}

type Insight = { ad_name?: string; spend?: string };

/** Spend per ad name for the days, or null with why. A stale copy beats nothing when Meta says no. */
export async function loadSpend(since: string, until: string, nowMs = Date.now()): Promise<{ rows: SpendRow[] | null; note: string | null; readAt: number | null }> {
  const key = `${since}|${until}`;
  const hit = cache.get(key);
  if (hit && nowMs - hit.at < TTL) return { rows: hit.rows, note: null, readAt: hit.at };
  const stale = (why: string) => (hit ? { rows: hit.rows, note: `${why}; showing spend from ${Math.round((nowMs - hit.at) / 60_000)} min ago`, readAt: hit.at } : { rows: null, note: why, readAt: null });
  try {
    const token = await metaToken();
    if (!token) return stale("Meta spend unavailable: no token in Leadogo for the ad account");
    const rows: SpendRow[] = [];
    let next: string | null = `${GRAPH}/act_${ACCOUNT}/insights?${new URLSearchParams({ access_token: token, level: "ad", fields: "ad_name,spend", time_range: JSON.stringify({ since, until }), limit: "500" })}`;
    while (next) {
      const j = (await (await fetch(next, { cache: "no-store" })).json()) as { data?: Insight[]; paging?: { next?: string }; error?: { message: string; code?: number } };
      if (j.error) return stale(`Meta spend unavailable: ${j.error.code === 17 ? "rate limited, try again in a few minutes" : j.error.message}`);
      for (const d of j.data ?? []) if (d.ad_name) rows.push({ ad: d.ad_name, spend: Number(d.spend ?? 0) });
      next = j.paging?.next ?? null;
    }
    cache.set(key, { at: nowMs, rows });
    return { rows, note: null, readAt: nowMs };
  } catch (e) {
    return stale(`Meta spend unavailable: ${(e as Error).message}`);
  }
}

export type Scoreboard = { window: WindowKey; since: string; until: string; tz: string; rows: ScoreRow[]; spendNote: string | null; spendReadAt: number | null };

export async function loadScoreboard(window: WindowKey, nowMs = Date.now()): Promise<Scoreboard> {
  const { since, until } = windowDays(window, nowMs);
  // A day of slack on the cut; scoreboard() trims to the window's Edmonton days.
  const from = new Date(nowMs - (WINDOWS[window] + 1) * 86_400_000).toISOString();
  const [registrants, bookings, spend] = await Promise.all([
    pageAll<RegistrantRow>((a, b) => db().from("registrants").select("id, email_hash, created_at, ad:attribution->>utm_content").gte("created_at", from).is("blocked_at", null).not("source", "in", "(test,guest)").order("created_at").order("id").range(a, b)),
    // A booking is always made after its sign-up, so the same cut finds every booking a window's sign-up holds.
    pageAll<BookingRow>((a, b) => db().from("bookings").select("registrant_id, status").gte("created_at", from).not("registrant_id", "is", null).order("id").range(a, b)),
    loadSpend(since, until, nowMs),
  ]);
  return { window, since, until, tz: AD_TZ, rows: scoreboard({ spend: spend.rows, registrants, bookings, since }), spendNote: spend.note, spendReadAt: spend.readAt };
}
