import { after } from "next/server";
import { db } from "@/lib/db";
import { bearerOk, parsePurchaseReport, type KitBuyerReport } from "@/lib/purchases";
import { sendFastStartWelcome } from "@/lib/fast-start-send";
import { getEvent, roomEvent } from "@/lib/events";
import { AILG_LIVE, liveEventsEnabled } from "@/lib/live-events";
import { register } from "@/lib/register";
import { saleStats } from "@/lib/sale-stats";

export const dynamic = "force-dynamic";

const BUYER_COLUMNS = "id, first_name, email, ip, attribution, session_date, event_id, event:events!inner(slug, join_mode)";
type RegistrantRow = { id: string; first_name: string | null; email: string | null; ip: string | null; attribution: Record<string, unknown> | null; session_date: string | null; event_id: string | null; event: { slug: string; join_mode?: string | null } };
// Keep recorded purchases working if this deployment precedes 059.
async function readBuyer<T>(read: (columns: string) => PromiseLike<{ data: T | null; error: { code: string } | null }>) {
  const result = await read(BUYER_COLUMNS);
  if (result.error?.code === "42703" && !liveEventsEnabled()) return read(BUYER_COLUMNS.replace(", join_mode", ""));
  return result;
}

const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 200) : null);

/** What the site needs to announce a sale (Slack) and send it to Hyros: the buyer as they registered, and their ad. */
function toBuyer(r: RegistrantRow) {
  const a = r.attribution ?? {};
  return { first_name: r.first_name, email: r.email, ip: r.ip, utm_campaign: str(a.utm_campaign), utm_content: str(a.utm_content), variant: str(a.variant), fbclid: str(a.fbclid) };
}

/** The kit's workshop (the site's CLASSROOM_EVENT). */
const KIT_EVENT = "ailg-r";

/**
 * A buyer the site couldn't tie to a registration (another browser, no rid): their upcoming registration by Whop's
 * email, else a new one made exactly like an opt-in (confirmation email included). Idempotent, so a Whop retry finds
 * the same registrant; an old page's past session date means the next session instead. ponytail: "upcoming" = a session from yesterday on; a buyer registered further back is
 * registered again for the next session, which is what they paid to attend.
 */
async function registrantForBuyer(buyer: KitBuyerReport): Promise<{ data: RegistrantRow | null; error: unknown }> {
  const event = await getEvent(KIT_EVENT).catch(() => null);
  if (!event) return { data: null, error: "unknown event" };
  const since = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const found = await readBuyer(columns => db().from("registrants").select(columns).eq("event_id", event.id).eq("email", buyer.email).gte("session_date", since).order("session_date", { ascending: false }).limit(1).maybeSingle<RegistrantRow>());
  if (found.error || found.data) return found;
  const r = await register({ event: KIT_EVENT, first_name: buyer.first_name, email: buyer.email, phone: "", session_date: buyer.session_date && buyer.session_date >= since ? buyer.session_date : null, registration_id: null, source: "site", attribution: {} });
  if (!r.ok) return { data: null, error: r.error };
  return readBuyer(columns => db().from("registrants").select(columns).eq("id", r.id).maybeSingle<RegistrantRow>());
}

async function buyerByRid(rid: string) {
  const direct = await readBuyer(columns => db().from("registrants").select(columns).eq("site_registration_id", rid).order("created_at", { ascending: false }).limit(1).maybeSingle<RegistrantRow>());
  if (direct.error || direct.data || !liveEventsEnabled()) return direct;

  // Like status, only resolve repeat IDs to an AILG Live seat. Fail before saving on a transient read error.
  const alias = await db().from("live_registration_aliases").select("registrant_id").eq("site_registration_id", rid).maybeSingle();
  if (!alias.data || alias.error) return { data: null, error: alias.error };
  return db().from("registrants").select(BUYER_COLUMNS).eq("id", alias.data.registrant_id).eq("event.slug", AILG_LIVE).maybeSingle<RegistrantRow>();
}

function liveEvent(r: RegistrantRow | null) {
  return r && !roomEvent(r.event) ? { event: r.event.slug } : {};
}

/** The take-rate counts for the Slack line, for the buyer's session and the day; null when unknown or a read fails. */
async function statsFor(r: RegistrantRow | null) {
  const eventId = r?.event_id ?? (await getEvent(KIT_EVENT).catch(() => null))?.id;
  if (!eventId) return null;
  // At most 2s: this runs after the announcement claim, and the site gives the whole call 8s.
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000));
  return Promise.race([saleStats(eventId, r?.session_date ?? null).catch(() => null), timeout]);
}
const SECRET = process.env.REGISTER_SECRET ?? "";

/**
 * POST /api/registrants/purchase (Bearer REGISTER_SECRET), MAR-5: futurerealestateagent's Whop webhook reports a kit
 * purchase (tied to the registrant by the site's registration id) or a refund (by the Whop payment id). One row per
 * payment: the first success writes it and a retry only links a registrant that arrived since, so a retry after the
 * refund never revives it; a refund flips it. Any 5xx makes the site answer Whop with a 5xx, so Whop retries.
 */
export async function POST(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), SECRET)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const report = parsePurchaseReport(body);
  if (!report) return Response.json({ error: "Bad request" }, { status: 400 });

  if (report.status === "refunded") {
    // ponytail: a refund that lands before its success is dropped (matched:false) and the late success is stored as paid.
    // Upserting a refunded row instead would store every BMS client refund too: Whop's refund.created carries no plan id.
    // A second (partial) refund of the same payment keeps the first refund's time; a $9.97 kit gets one refund.
    const up = await db().from("purchases").update({ status: "refunded", refunded_at: report.at }).eq("payment_id", report.paymentId).is("refunded_at", null);
    if (up.error) return Response.json({ error: "Update failed" }, { status: 500 });
    // Read the stored seat before claiming. A failed lookup must not announce a live refund as recorded.
    const purchase = await readBuyer(columns => db().from("purchases").select(`buyer:registrants(${columns})`).eq("payment_id", report.paymentId)
      .maybeSingle<{ buyer: RegistrantRow | null }>());
    if (purchase.error) return Response.json({ error: "Lookup failed" }, { status: 500 });
    const reg = purchase.data?.buyer ?? null;
    // Last step: `first` for the one call that claims the refund's announcement. Another product's refund has no row here.
    const claim = await db().from("purchases").update({ refund_announced_at: new Date().toISOString() }).eq("payment_id", report.paymentId).eq("status", "refunded").is("refund_announced_at", null).select("registrant_id");
    if (claim.error) return Response.json({ error: "Update failed" }, { status: 500 });
    const row = claim.data?.[0];
    return Response.json({ ok: true, first: Boolean(row), buyer: row && reg ? toBuyer(reg) : null, stats: row ? await statsFor(reg) : null, ...liveEvent(reg) });
  }

  const reg = report.rid
    ? await buyerByRid(report.rid)
    : await registrantForBuyer(report.buyer!);
  if (reg.error) return Response.json({ error: "Lookup failed" }, { status: 500 });
  // A retry (or a success after its refund) writes nothing, so a refunded row stays refunded.
  const up = await db().from("purchases").upsert(
    { payment_id: report.paymentId, registrant_id: reg.data?.id ?? null, site_registration_id: report.rid, product: report.product, status: "succeeded", amount: report.amount, currency: report.currency, purchased_at: report.at },
    { onConflict: "payment_id", ignoreDuplicates: true },
  ).select("id");
  if (up.error) return Response.json({ error: "Save failed" }, { status: 500 });
  if (reg.data && !up.data?.length) {
    const link = await db().from("purchases").update({ registrant_id: reg.data.id }).eq("payment_id", report.paymentId).is("registrant_id", null);
    if (link.error) return Response.json({ error: "Save failed" }, { status: 500 });
  }
  // After the response: the site gives us 8s, a Postmark send can take 15s, and a timed-out webhook would be retried
  // while this claim is held, losing the email.
  const r = reg.data;
  if (r?.email) after(() => sendFastStartWelcome(report.paymentId));
  // Last step: `first` for the one call that claims the sale's announcement (the site's Hyros order + Slack line), so a
  // 500 or timeout before here leaves it for Whop's retry. A refunded row is never announced as a sale.
  // ponytail: a timeout after this claim commits loses that one announcement; the Slack channel would show the gap.
  const claim = await db().from("purchases").update({ announced_at: new Date().toISOString() }).eq("payment_id", report.paymentId).eq("status", "succeeded").is("announced_at", null).select("id");
  if (claim.error) return Response.json({ error: "Save failed" }, { status: 500 });
  const first = (claim.data ?? []).length > 0;
  return Response.json({ ok: true, registrant: Boolean(reg.data), first, buyer: r ? toBuyer(r) : null, stats: first ? await statsFor(r) : null, ...liveEvent(r) });
}
