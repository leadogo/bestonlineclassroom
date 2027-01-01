import { LIVE_SLUG_FILTER } from "./events.ts";
import { AILG_LIVE } from "./live-events.ts";
// Larry's "unlock fast track 1 for jane@x.com" (MAR-34, William Dec 17): anyone in Slack can resend a buyer's Fast-Start
// welcome to any address, and an address with no purchase gets the product as a free grant. A grant is a purchases row
// (source 'grant', amount 0, payment_id grant_<uuid>) so the buyer page accepts it unchanged; every sales reader filters
// source = 'whop', so a grant is never a sale. A refunded purchase is never unlocked again. The link comes back in every
// case it exists, so CS can paste it when the email doesn't land. The logic takes its database and Postmark as `deps`.
import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { accessToken, fastStartUrl } from "./fast-start.ts";
import { sendWelcomeTo } from "./fast-start-send.ts";

/** Larry's product names → the purchases.product they unlock. A future product is one line. */
export const UNLOCK_PRODUCTS: Readonly<Record<string, string>> = { "fast-start": "katherine_starter_kit" };

export type UnlockStatus = "resent" | "granted" | "refunded" | "suppressed" | "failed" | "not_found" | "off";
export type UnlockResult = { status: UnlockStatus; link: string | null; payment_id: string | null; reason?: string };
export type UnlockInput = { email: string; product: string; receipt?: string | null; asked_by: string };

export type PurchaseRow = { payment_id: string; product: string; status: string; refunded_at: string | null; registrant_id: string | null; email: string | null; created_at: string };
export type Grant = { payment_id: string; product: string; email: string; granted_by: string; registrant_id: string | null; purchased_at: string };
export type UnlockDeps = {
  byPayment: (paymentId: string) => Promise<PurchaseRow | null>;
  /** The product's purchases whose own email or registrant's email is `email` (any case). */
  byEmail: (product: string, email: string) => Promise<PurchaseRow[]>;
  /** The newest registration with this email (any case), for a grant's link to a session and a first name. */
  registrant: (email: string) => Promise<{ id: string; first_name: string | null } | null>;
  buyer: (registrantId: string | null) => Promise<{ firstName: string; event: string | null }>;
  /** Saves the address on the purchase (the recording email follows it) and marks the welcome sent if it never was,
   * so the welcome backfill doesn't send a second one. */
  saveEmail: (paymentId: string, email: string) => Promise<void>;
  /** false when a grant for this product and address already exists (two asks at once). */
  insertGrant: (g: Grant) => Promise<boolean>;
  send: typeof sendWelcomeTo;
  secret: string;
  on: boolean;
};

// A plain address only: no `*` or `%` (PostgREST and SQL wildcards) can reach a lookup and match another buyer.
const EMAIL = /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
export const cleanEmail = (v: unknown) => (typeof v === "string" && v.trim().length <= 254 && EMAIL.test(v.trim()) ? v.trim().toLowerCase() : null);
/** A Whop receipt as CS pastes it ("rZQlnLv3K5KgEQ" or "pay_rZQlnLv3K5KgEQ") → its payment id. */
export const receiptPaymentId = (r: string) => (/^[A-Za-z0-9]{6,60}$/.test(r) ? `pay_${r}` : /^pay_[A-Za-z0-9]{6,60}$/.test(r) ? r : null);

const live = (p: PurchaseRow) => p.status === "succeeded" && !p.refunded_at;
/** The newest paid, unrefunded purchase; else the newest refunded one, so a refund is reported, not regranted. */
export function pickPurchase(rows: PurchaseRow[]): PurchaseRow | null {
  const newest = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  return newest.find(live) ?? newest[0] ?? null;
}

export async function unlock(input: UnlockInput, deps: UnlockDeps): Promise<UnlockResult> {
  const product = UNLOCK_PRODUCTS[input.product];
  const email = cleanEmail(input.email);
  if (!product || !email) throw new Error("bad input");
  if (!deps.on) return { status: "off", link: null, payment_id: null, reason: "the Fast-Start email is switched off" };
  const link = (paymentId: string) => fastStartUrl(accessToken(paymentId, deps.secret));

  let row: PurchaseRow | null;
  if (input.receipt) {
    const id = receiptPaymentId(input.receipt);
    row = id ? await deps.byPayment(id) : null;
    if (!row || row.product !== product) return { status: "not_found", link: null, payment_id: null, reason: `no Fast-Start purchase with receipt ${input.receipt}` };
  } else {
    row = pickPurchase(await deps.byEmail(product, email));
  }
  if (row && !live(row)) return { status: "refunded", link: null, payment_id: row.payment_id, reason: "this purchase was refunded" };

  let status: "resent" | "granted" = "resent";
  let buyer;
  const found = row;
  if (row) {
    buyer = await deps.buyer(row.registrant_id);
  } else {
    const reg = await deps.registrant(email);
    const grant = { payment_id: `grant_${randomUUID()}`, product, email, granted_by: input.asked_by.slice(0, 200), registrant_id: reg?.id ?? null, purchased_at: new Date().toISOString() };
    if (await deps.insertGrant(grant)) {
      row = { ...grant, status: "succeeded", refunded_at: null, created_at: grant.purchased_at };
      status = "granted";
      buyer = { firstName: reg?.first_name ?? "", event: null };
    } else {
      row = pickPurchase(await deps.byEmail(product, email)); // the grant a concurrent ask just made
      if (!row) throw new Error("grant conflict without a row");
      buyer = await deps.buyer(row.registrant_id);
    }
  }

  const res = await deps.send(row.payment_id, email, buyer.firstName, buyer.event);
  const out = { link: link(row.payment_id), payment_id: row.payment_id };
  if (res.ok) {
    // Only after a send that worked, so a mistyped ask that bounces never redirects the buyer's recording email.
    if (found) {
      if (found.email !== email) console.log("[fast-start] unlock moved email", { payment_id: found.payment_id, from: found.email, to: email });
      await deps.saveEmail(found.payment_id, email);
    }
    return { status, ...out };
  }
  if (res.code === 406) return { status: "suppressed", ...out, reason: `Postmark won't send to ${email}: it bounced or marked us as spam before` };
  return { status: "failed", ...out, reason: res.error ?? "the email didn't send" };
}

/** `%` and `_` are wildcards to ilike; an address like jane_doe@x.com must match only itself. */
const exact = (email: string) => email.replace(/[\\%_]/g, (c) => `\\${c}`);
const COLUMNS = "payment_id, product, status, refunded_at, registrant_id, email, created_at";

export function dbUnlockDeps(env: Record<string, string | undefined>): UnlockDeps {
  const fail = (what: string, e: { message: string } | null) => { if (e) throw new Error(`${what}: ${e.message}`); };
  return {
    secret: env.FAST_START_SECRET ?? "",
    on: env.VIP_WELCOME_ON === "1" && Boolean(env.FAST_START_SECRET),
    byPayment: async (id) => {
      const r = await db().from("purchases").select(COLUMNS).eq("payment_id", id).maybeSingle<PurchaseRow>();
      fail("purchase", r.error);
      return r.data;
    },
    byEmail: async (product, email) => {
      // AILG Live purchases can be linked only by registration. Free grants still use recorded seats only.
      const regs = await db().from("registrants").select("id, event:events!inner(slug)").eq("silent", false)
        .or(`slug.eq.${AILG_LIVE},slug.not.in.${LIVE_SLUG_FILTER}`, { referencedTable: "event" })
        .ilike("email", exact(email)).limit(50);
      fail("registrants", regs.error);
      const ids = (regs.data ?? []).map((r) => r.id as string);
      // purchases.email is only ever written lower-cased (grants and saves), so an exact match is enough.
      const own = await db().from("purchases").select(COLUMNS).eq("product", product).eq("email", email).returns<PurchaseRow[]>();
      fail("purchases", own.error);
      const viaReg = ids.length ? await db().from("purchases").select(COLUMNS).eq("product", product).in("registrant_id", ids).returns<PurchaseRow[]>() : { data: [], error: null };
      fail("purchases", viaReg.error);
      const all = new Map([...(own.data ?? []), ...(viaReg.data ?? [])].map((p) => [p.payment_id, p]));
      return [...all.values()];
    },
    registrant: async (email) => {
      const r = await db().from("registrants").select("id, first_name, event:events!inner(slug)").eq("silent", false).not("event.slug", "in", LIVE_SLUG_FILTER).ilike("email", exact(email)).order("created_at", { ascending: false }).limit(1).maybeSingle<{ id: string; first_name: string | null }>();
      fail("registrant", r.error);
      return r.data;
    },
    buyer: async (id) => {
      if (!id) return { firstName: "", event: null };
      const r = await db().from("registrants").select("first_name, event:events(slug)").eq("silent", false)
        .eq("id", id).maybeSingle<{ first_name: string | null; event: { slug: string } | null }>();
      fail("registrant", r.error);
      return { firstName: r.data?.first_name ?? "", event: r.data?.event?.slug ?? null };
    },
    saveEmail: async (paymentId, email) => {
      const r = await db().from("purchases").update({ email }).eq("payment_id", paymentId);
      fail("save email", r.error);
      const w = await db().from("purchases").update({ welcome_sent_at: new Date().toISOString() }).eq("payment_id", paymentId).is("welcome_sent_at", null);
      fail("mark welcome", w.error);
    },
    insertGrant: async (g) => {
      // welcome_sent_at set: the welcome backfill and the recording email never pick a grant up (they also filter source).
      const r = await db().from("purchases").insert({ ...g, source: "grant", status: "succeeded", amount: 0, welcome_sent_at: g.purchased_at });
      if (r.error?.code === "23505") return false;
      fail("grant", r.error);
      return true;
    },
    send: sendWelcomeTo,
  };
}
