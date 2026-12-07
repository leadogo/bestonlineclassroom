// MAR-5: the site's Whop webhook reports kit purchases and refunds here. Validation and the auth check, without a
// database (tested). The Whop payment id is the row key, so a Whop retry rewrites the same row.
import { timingSafeEqual } from "node:crypto";

export const PRODUCTS: ReadonlySet<string> = new Set(["katherine_starter_kit"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYMENT_ID = /^[A-Za-z0-9_-]{1,200}$/;

export type PurchaseReport =
  | { status: "succeeded"; rid: string; paymentId: string; product: string; amount: number; currency: string; at: string }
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
  if (!rid || amount === null || !currency) return null;
  return { status: "succeeded", rid, paymentId, product, amount, currency, at: iso(b.at) };
}

export type VipLinks = { skool: string; pdf: string; planner: string };

/** The VIP links from the environment, or null when the welcome email is off (VIP_WELCOME_ON unset or a link missing). */
export function vipLinksFromEnv(env: Record<string, string | undefined>): VipLinks | null {
  const skool = env.VIP_SKOOL_URL, pdf = env.VIP_KIT_PDF_URL, planner = env.VIP_PLANNER_URL;
  return env.VIP_WELCOME_ON === "1" && skool && pdf && planner ? { skool, pdf, planner } : null;
}

/** The buyer's welcome email (MAR-5 VIP delivery). Copy is William's draft-for-review in briefs/mar-vip-delivery-plan.md. */
export function vipWelcome(firstName: string, links: VipLinks): { subject: string; text: string } {
  const name = firstName.trim() || "there";
  return {
    subject: "You're in: your Katherine Starter Kit + VIP access",
    text: [
      `Hi ${name},`,
      "You're in. Thanks for grabbing the Katherine Starter Kit.",
      "Here's everything, in one place:",
      `1. Your scripts (PDF): ${links.pdf}\n2. Your 7-day planner: ${links.planner}\n3. The VIP section in our Skool community: ${links.skool}\nYou'll get a Skool invite at this email address. Accept it, then open the "VIP: Katherine Starter Kit" course.`,
      "After each live workshop, we add the recording to the VIP section, so you can rewatch it any time.",
      "Start with Day 1 of the planner tonight. It takes about 20 minutes.",
      "Questions? Just reply to this email. A real person on my team reads every one.",
      "William Kabrall",
    ].join("\n\n"),
  };
}
