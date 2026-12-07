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

export type VipLinks = { skool: string; pdf: string; planner?: string };

/** The VIP email's sender (William, Dec 6): needs bookmoreshowings.com verified in Postmark before VIP_WELCOME_ON. */
export const VIP_FROM = "William Kabrall <admin@bookmoreshowings.com>";

/**
 * The VIP links from the environment, or null when the welcome email is off (VIP_WELCOME_ON unset, or the Skool or PDF
 * link missing). The planner is optional: William's own planner is coming, and its line appears once VIP_PLANNER_URL is set.
 */
export function vipLinksFromEnv(env: Record<string, string | undefined>): VipLinks | null {
  const skool = env.VIP_SKOOL_URL, pdf = env.VIP_KIT_PDF_URL, planner = env.VIP_PLANNER_URL;
  return env.VIP_WELCOME_ON === "1" && skool && pdf ? { skool, pdf, ...(planner ? { planner } : {}) } : null;
}

/** The buyer's welcome email (MAR-5 VIP delivery). Copy: briefs/mar-vip-delivery-plan.md, with William's Dec 6 answers. */
export function vipWelcome(firstName: string, links: VipLinks): { subject: string; text: string } {
  const name = firstName.trim() || "there";
  const items = [
    `Your call scripts (PDF): ${links.pdf}`,
    ...(links.planner ? [`Your Dial Calculator (how many dials a day your goal takes): ${links.planner}`] : []),
    `Your private course in our Skool community: ${links.skool}\nYou'll get a Skool invite at this email address. Accept it, then open "The AI Appointment Fast-Start" course.`,
  ];
  return {
    subject: "You're in: The AI Appointment Fast-Start",
    text: [
      `Hi ${name},`,
      "You're in. Thanks for grabbing The AI Appointment Fast-Start.",
      "Here's everything, in one place:",
      items.map((t, i) => `${i + 1}. ${t}`).join("\n"),
      "The AI For Realtors 2027 training and your lifetime workshop recording get added to \"The AI Appointment Fast-Start\" course in Skool. The recording goes up after each live workshop, so you can rewatch it any time.",
      "Questions? Just reply to this email. A real person on my team reads every one.",
      "William Kabrall",
    ].join("\n\n"),
  };
}
