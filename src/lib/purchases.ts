// MAR-5: the site's Whop webhook reports kit purchases and refunds here. Validation and the auth check, without a
// database (tested). The Whop payment id is the row key, so a Whop retry rewrites the same row.
import { timingSafeEqual } from "node:crypto";
import { cleanName } from "./chat-filter.ts";
import { normalizeEmail } from "./registrants.ts";

export const PRODUCTS: ReadonlySet<string> = new Set(["katherine_starter_kit"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYMENT_ID = /^[A-Za-z0-9_-]{1,200}$/;

export type KitBuyerReport = { email: string; first_name: string; session_date: string | null };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type PurchaseReport =
  /**
   * `rid` only when the site trusted it (the buyer's browser registered as it); otherwise `buyer` (Whop's email and name,
   * the session date from the page) decides who bought, and an unknown buyer is registered (MAR-5, William Dec 7).
   */
  | { status: "succeeded"; rid: string | null; buyer: KitBuyerReport | null; paymentId: string; product: string; amount: number; currency: string; at: string }
  | { status: "refunded"; paymentId: string; product: string; at: string };

/** Constant-time Bearer check; an unset secret refuses everything. */
export function bearerOk(header: string | null, secret: string): boolean {
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

const iso = (seconds: unknown) => (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 1_500_000_000 ? new Date(seconds * 1000).toISOString() : new Date().toISOString());

/** The webhook's body → a report we store, or null (rejected with 400). */
export function parsePurchaseReport(body: unknown): PurchaseReport | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const paymentId = typeof b.payment_id === "string" && PAYMENT_ID.test(b.payment_id) ? b.payment_id : null;
  const product = typeof b.product === "string" && PRODUCTS.has(b.product) ? b.product : null;
  if (!paymentId || !product) return null;
  if (b.status === "refunded") return { status: "refunded", paymentId, product, at: iso(b.at) };
  if (b.status !== "succeeded") return null;
  const rid = typeof b.rid === "string" && UUID.test(b.rid) ? b.rid.toLowerCase() : null;
  const amount = typeof b.amount === "number" && Number.isFinite(b.amount) && b.amount >= 0 && b.amount < 100_000 ? Math.round(b.amount * 100) / 100 : null;
  const currency = typeof b.currency === "string" && /^[A-Za-z]{3}$/.test(b.currency) ? b.currency.toUpperCase() : null;
  const email = normalizeEmail(b.email);
  const buyer = email ? { email, first_name: cleanName(String(b.first_name ?? "").trim().slice(0, 60)) ?? "Guest", session_date: typeof b.session_date === "string" && DATE.test(b.session_date) ? b.session_date : null } : null;
  if ((!rid && !buyer) || amount === null || !currency) return null;
  return { status: "succeeded", rid, buyer, paymentId, product, amount, currency, at: iso(b.at) };
}
