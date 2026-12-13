// LOG-31: kit buyers per ad for leadogo (GET /api/metrics/kit-buyers). Counts only, never who bought (tested).
export const UNATTRIBUTED = "UNATTRIBUTED";

/** The same key as leadogo's normalizeAdName (matrix/reconcile.ts): the part after the first " · ", then "- Copy", "- Copy N", "(Fixed)" and "- Fixed" stripped until stable. */
export function normalizeAdName(raw: string | null | undefined): string {
  if (!raw) return "";
  const idx = raw.indexOf(" · ");
  let name = idx >= 0 ? raw.slice(idx + 3) : raw;
  let prev = "";
  while (prev !== name) {
    prev = name;
    name = name.replace(/\s*-\s*Copy(\s*\d+)?$/i, "").replace(/\s*[-(]\s*Fixed\s*\)?$/i, "").trim();
  }
  return name;
}

export type KitPurchase = { product: string; status: string; refunded_at: string | null; purchased_at: string | null; created_at: string; utm_content: string | null };
export type KitBuyerRow = { ad_name: string; kit_buyers: number; first_purchase_at: string; last_purchase_at: string };

/** One row per ad (most buyers first): succeeded, unrefunded purchases of `product`, with `since`/`until` as inclusive UTC dates on purchased_at. */
export function kitBuyerRows(purchases: KitPurchase[], product: string, since: string | null, until: string | null): { total: number; rows: KitBuyerRow[] } {
  const from = since ? Date.parse(`${since}T00:00:00.000Z`) : null;
  const to = until ? Date.parse(`${until}T00:00:00.000Z`) + 86_400_000 : null;
  const byAd = new Map<string, KitBuyerRow>();
  let total = 0;
  for (const p of purchases) {
    if (p.product !== product || p.status !== "succeeded" || p.refunded_at) continue;
    // A row the webhook stored without Whop's time falls back to when it arrived.
    const ms = Date.parse(p.purchased_at ?? p.created_at);
    if ((from !== null && ms < from) || (to !== null && ms >= to)) continue;
    const at = new Date(ms).toISOString();
    const ad_name = normalizeAdName(p.utm_content) || UNATTRIBUTED;
    const row = byAd.get(ad_name);
    if (!row) byAd.set(ad_name, { ad_name, kit_buyers: 1, first_purchase_at: at, last_purchase_at: at });
    else {
      row.kit_buyers++;
      if (at < row.first_purchase_at) row.first_purchase_at = at;
      if (at > row.last_purchase_at) row.last_purchase_at = at;
    }
    total++;
  }
  return { total, rows: [...byAd.values()].sort((a, b) => b.kit_buyers - a.kit_buyers || a.ad_name.localeCompare(b.ad_name)) };
}
