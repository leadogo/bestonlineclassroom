// The ad scoreboard (LOG-23): cost per booked call per ad, the number Jeremy's rule judges on. Pure, so the page and
// the tests read the same rows. Ads are keyed by name: Meta's ad_name is what lands in utm_content, and several Meta
// ads can share a name, so their spend is summed.

export const AD_TZ = "America/Edmonton"; // the Meta account's day (act_588004036091285)
export const WINDOWS = { "72h": 3, "7d": 7, "30d": 30 } as const;
export type WindowKey = keyof typeof WINDOWS;
export const SCALE_MAX = 1500;
export const HOLD_MAX = 1830;

export type SpendRow = { ad: string; spend: number };
export type RegistrantRow = { id: string; email_hash: string | null; ad: string | null; created_at: string };
export type BookingRow = { registrant_id: string | null; status: string | null };
export type Tag = "scale" | "hold" | "kill";
export type ScoreRow = { ad: string; spend: number | null; optins: number; booked: number; bookPct: number | null; perOptin: number | null; perBooked: number | null; tag: Tag | null };

/** Admins only: where anyone else is sent instead (signed out to /login, moderators back to /admin). */
export function scoreboardRedirect(member: { role: string } | null): string | null {
  return !member ? "/login" : member.role === "admin" ? null : "/admin";
}

export const windowOf = (w: string | undefined): WindowKey => (w && Object.hasOwn(WINDOWS, w) ? (w as WindowKey) : "72h");

/** Meta's next-page link, only if it is the same insights read: the token can write, and Graph takes `method=` on a GET. */
export function insightsNext(next: string | undefined, path: string): string | null {
  if (!next) return null;
  try {
    const u = new URL(next);
    return u.protocol === "https:" && u.host === "graph.facebook.com" && u.pathname === path && !u.searchParams.has("method") ? next : null;
  } catch {
    return null;
  }
}

/** A calendar day (YYYY-MM-DD) in the ad account's time zone. */
export const dayIn = (ms: number, tz = AD_TZ) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(ms);

/** The window's first and last day: today plus the days before it, counted on the calendar so a clock change can't shift it. */
export function windowDays(key: WindowKey, nowMs: number, tz = AD_TZ): { since: string; until: string } {
  const until = dayIn(nowMs, tz);
  const [y, m, d] = until.split("-").map(Number);
  return { since: new Date(Date.UTC(y, m - 1, d - (WINDOWS[key] - 1))).toISOString().slice(0, 10), until };
}

/** scale at or under $1,500 a booked call, hold to $1,830, kill above that or $1,500+ spent with nothing booked. No tag without spend, or before $1,500 with nothing booked. */
export function tagFor(spend: number | null, booked: number): Tag | null {
  if (!spend) return null;
  if (booked === 0) return spend >= SCALE_MAX ? "kill" : null;
  const per = spend / booked;
  return per <= SCALE_MAX ? "scale" : per <= HOLD_MAX ? "hold" : "kill";
}

const cancelled = (s: string | null) => ["cancelled", "canceled"].includes((s ?? "").toLowerCase());

/**
 * One row per ad, most spend first. Opt-ins are people (deduped by email, the first sign-up in the window gets the
 * credit); a person is booked if any of their sign-ups holds a booking that is not cancelled. `spend` null means
 * Meta could not be read: costs and tags stay empty rather than read as free.
 */
export function scoreboard(input: { spend: SpendRow[] | null; registrants: RegistrantRow[]; bookings: BookingRow[]; since: string }): ScoreRow[] {
  const booked = new Set(input.bookings.filter((b) => b.registrant_id && !cancelled(b.status)).map((b) => b.registrant_id!));
  const people = new Map<string, { ad: string; at: string; booked: boolean }>();
  for (const r of input.registrants) {
    if (dayIn(Date.parse(r.created_at)) < input.since) continue;
    const key = r.email_hash || r.id;
    const p = people.get(key);
    const ad = r.ad?.trim() || "(none)";
    if (!p) people.set(key, { ad, at: r.created_at, booked: booked.has(r.id) });
    else {
      if (r.created_at < p.at) Object.assign(p, { ad, at: r.created_at });
      p.booked ||= booked.has(r.id);
    }
  }
  const rows = new Map<string, { spend: number; optins: number; booked: number }>();
  const row = (ad: string) => rows.get(ad) ?? rows.set(ad, { spend: 0, optins: 0, booked: 0 }).get(ad)!;
  for (const s of input.spend ?? []) row(s.ad).spend += s.spend;
  for (const p of people.values()) {
    const r = row(p.ad);
    r.optins++;
    if (p.booked) r.booked++;
  }
  const out: ScoreRow[] = [...rows].map(([ad, r]) => {
    const spend = input.spend ? r.spend : null;
    return { ad, spend, optins: r.optins, booked: r.booked, bookPct: r.optins ? r.booked / r.optins : null, perOptin: spend !== null && r.optins ? spend / r.optins : null, perBooked: spend && r.booked ? spend / r.booked : null, tag: tagFor(spend, r.booked) };
  });
  return out.sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0) || b.optins - a.optins || a.ad.localeCompare(b.ad));
}
