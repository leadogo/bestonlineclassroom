import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CHALLENGE_NAME } from "./live-events.ts";
import { UUID_RE } from "./registrants.ts";
import { postmarkConfigured, sendEmail } from "./postmark.ts";
import { escapeMrkdwn, postNotice } from "./slack.ts";
import { activeVipGuide, contentReady, guideReady, recordings, vipEmail, vipGuideEmail, vipHeadline, type Access } from "./vip-assets.ts";
import { vipZoom, VipZoomUnavailable } from "./vip-zoom.ts";

type Effect = "welcome" | "recordings" | "sale" | "refund";
type Seat = { day2_id: string; event_id: string; day2: string; day2_start: string; starts_at: string; purchased: boolean };
type Receipt = Access & { occurrence_id: string | null } & Record<Effect, string | null> & {
  needs_refund: keyof typeof refundReasons | null; zoom_attempts: number;
  email: string; zoom_id: string | null; refunded_at: string | null; cancelled_at: string | null;
};
const services = { zoom: vipZoom, mail: sendEmail, notice: postNotice };
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();

const channel = "C087WRUKNBB";
const refundReasons = {
  invalid_proof: "missing or invalid seat proof", invalid_amount: "unexpected price or currency",
  invalid_buyer: "invalid buyer details", unknown_seat: "unknown Challenge seat",
  late_payment: "Day 2 already started", duplicate: "seat or email already purchased",
  unavailable: "delivery unavailable",
};

// Cache only the shared Zoom lookup. A refund, sale, blocked seat or cutoff
// must take effect immediately, even on a warm instance.
export function occurrenceCache(check: (starts: string) => Promise<unknown>, now = Date.now) {
  let entry: { key: string; expires: number; check: Promise<unknown> } | undefined;
  return async (meeting: string, starts: string) => {
    const key = meeting + ":" + starts;
    if (!entry || entry.key !== key || now() >= entry.expires) {
      entry = { key, expires: now() + 60000, check: check(starts) };
    }
    const current = entry;
    try { await current.check; }
    catch (error) {
      if (current === entry) entry = undefined;
      throw error;
    }
  };
}
const checkOccurrence = occurrenceCache(starts => vipZoom().occurrence(starts));

// The reason and payment ID are enough to reconcile in Whop. No buyer data,
// metadata or provider messages go to Slack. Claim before posting, even if
// the bridge subsequently times out.
async function alertOnce(db: SupabaseClient, id: string, reason: string, notify: typeof postNotice, worker?: string) {
  const claim = db.from("challenge_vip").update({
    alert_reason: reason, alert_claimed_at: iso(),
  }).eq("payment_id", id).is("alert_claimed_at", null);
  if (worker) claim.eq("worker", worker);
  const result = await claim.select("payment_id");
  if (result.error) throw Error("VIP alert claim failed");
  if (!result.data.length) return;
  const notice = await notify(channel, {
    kind: "alert", headline: `${CHALLENGE_NAME} VIP payment needs review`,
    note: escapeMrkdwn(id + " · " + reason),
  }).catch(() => null);
  if (!notice?.ok) {
    console.error("[vip] Reconcile unconfirmed Slack alert", id);
    return;
  }
  const saved = await db.from("challenge_vip").update({ alert_sent_at: iso() }).eq("payment_id", id);
  if (saved.error) console.error("[vip] Alert receipt unconfirmed", id);
}

class ReviewDelivery extends Error {}

// An expired worker can recover a Zoom registration. An unconfirmed external
// send stays reserved for reconciliation, never replayed by cron or Whop.
export async function fulfillVip(db: SupabaseClient, id: string, api = services) {
  const worker = randomUUID();
  const table = () => db.from("challenge_vip");
  const { data: row, error } = await table().update({ worker, lease_until: iso(90000) })
    .eq("payment_id", id).lte("due_at", iso()).or("lease_until.is.null,lease_until.lt." + iso())
    .select().maybeSingle<Receipt>();
  if (error) throw Error("VIP lease failed");
  if (!row) return;
  function edit(values: object) {
    return table().update(values).eq("payment_id", id).eq("worker", worker);
  }
  async function save(values: object, active = false) {
    const update = edit(values);
    if (active) update.is("refunded_at", null);
    const result = await update.select("payment_id").single();
    if (result.error) throw Error("VIP lease lost");
  }
  const once = async (key: Effect) => {
    if (row[key] === "sent") return;
    if (row[key]) throw new ReviewDelivery("Check " + key + " delivery");
    const includeGuide = key === "welcome" && guideReady();
    const claim = edit({ [key]: "reserved" }).is(key, null);
    if (key !== "refund") claim.is("refunded_at", null);
    if ((await claim.select("payment_id").single()).error) throw Error("VIP claim lost");
    const result = key === "welcome" || key === "recordings"
      ? await api.mail({ to: row.email, ...vipEmail(row, key, includeGuide) })
      : await api.notice(channel, { kind: "receipt", emoji: key === "sale" ? "💰" : "↩️",
        headline: vipHeadline(row, key === "refund") });
    if (!result.ok) {
      throw new ReviewDelivery("Check " + key + " delivery");
    }
    await save({ [key]: "sent", ...(includeGuide && { guide: "sent" }) });
  };

  let due: string | null = iso(60000);
  let registering = false;
  try {
    if (row.needs_refund) {
      const reason = refundReasons[row.needs_refund];
      await alertOnce(db, id, "Check for refund · " + (reason ?? "unfulfilled payment"), api.notice, worker);
      due = null;
    } else if (row.refunded_at) {
      if (!row.cancelled_at) {
        if (row.occurrence_id) {
          await api.zoom().registration({ meeting_id: row.meeting_id, occurrence_id: row.occurrence_id }, row).cancel();
        }
        await save({ cancelled_at: iso() });
      }
      await once("refund");
      due = null;
    } else {
      const stuck = (["welcome", "sale", "recordings"] as const).find(key => row[key] === "reserved");
      if (stuck) throw new ReviewDelivery("Check " + stuck + " delivery");
      if (!row.zoom_url) {
        // Whop can acknowledge once the receipt is durable. Bound retries
        // for outages and approvals that never yield a personal link.
        if (row.zoom_attempts >= 3) throw new ReviewDelivery("Check for refund · Zoom registration incomplete");
        await save({ zoom_attempts: row.zoom_attempts + 1 }, true);
        registering = true;
        const zoom = api.zoom();
        const room = await zoom.occurrence(row.starts_at);
        if (room.meeting_id !== row.meeting_id || (row.occurrence_id && room.occurrence_id !== row.occurrence_id)) {
          throw new ReviewDelivery("Check for refund · VIP schedule changed");
        }
        // Pin the occurrence before the first external write. A refund can then
        // cancel even when Zoom accepted the request but its response was lost.
        await save({ occurrence_id: room.occurrence_id }, true);
        const url = await zoom.registration(room, row).approve(zoom_id => save({ zoom_id }, true));
        await save({ zoom_url: url }, true);
        registering = false;
      }
      // A Slack outage must never prevent either email.
      const mail = async () => {
        await once("welcome");
        if (Date.now() < Date.parse(row.starts_at)) return row.starts_at;
        if (!await recordings(db, row)) return iso(300000);
        await once("recordings");
        return null;
      };
      const [email, slack] = await Promise.allSettled([mail(), once("sale")]);
      for (const delivery of [email, slack]) {
        if (delivery.status === "rejected" && delivery.reason instanceof ReviewDelivery) throw delivery.reason;
      }
      if (email.status === "rejected" || slack.status === "rejected") throw Error("VIP fulfillment incomplete");
      due = email.value;
    }
  } catch (error) {
    // Never stop retrying an unfinished Zoom cancellation.
    if (registering && !(error instanceof VipZoomUnavailable || error instanceof ReviewDelivery)
      && row.zoom_attempts + 1 < 3) return; // finally releases the lease and schedules the next attempt.
    if (error instanceof ReviewDelivery || registering) {
      await alertOnce(db, id, error instanceof ReviewDelivery ? error.message : "Check for refund · Zoom unavailable", api.notice, worker);
      due = null;
    } else throw error;
  } finally {
    // Never overwrite a concurrent refund's immediate due time with Day 2.
    const finish = edit({ worker: null, lease_until: null, due_at: due });
    if (!row.refunded_at) finish.is("refunded_at", null);
    const result = await finish.select("payment_id");
    if (result.error) throw Error("VIP release failed");
    if (!result.data.length && !row.refunded_at) await save({ worker: null, lease_until: null, due_at: iso() });
  }
}

function freePromoAllowed(value: unknown) {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return !!code && (process.env.CHALLENGE_VIP_FREE_PROMOS ?? "").split(",").some(item => item.trim().toUpperCase() === code);
}

export async function vipRequest(db: SupabaseClient, input: Record<string, unknown>, api = services) {
  const { action, rid, date, id, name, email, cents, reason } = input;
  const invalid = { ok: false };
  if (action !== "ready" && action !== "link" &&
      (typeof id !== "string" || !/^pay_[\w]{1,100}$/.test(id))) return invalid;
  if (action === "guide") return { ok: true, active: await activeVipGuide(db, String(id), input.proof) };
  async function record(purchase: object | null) {
    const result = await db.rpc("record_challenge_vip", {
      p_payment: id, p_purchase: purchase, p_known: input.known === true,
    });
    if (result.error) throw Error("VIP receipt unavailable");
    if (result.data) await fulfillVip(db, String(id), api);
    return { ok: true, handled: result.data === true };
  }
  function review(needs_refund: keyof typeof refundReasons) {
    return record({ needs_refund });
  }
  if (action === "refund") return record(null);
  if (action === "reconcile") {
    if (reason !== "invalid_proof" && reason !== "invalid_amount" && reason !== "invalid_buyer") return invalid;
    return review(reason);
  }
  if (action !== "ready" && action !== "link" && action !== "paid") return invalid;
  // Check independently of FREA. Never store the code on a receipt or send it to Slack.
  if (action === "paid" && cents !== 2997 && !(cents === 0 && freePromoAllowed(input.promo))) return review("invalid_amount");
  if (typeof rid !== "string" || !UUID_RE.test(rid) || typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) {
    return action === "paid" ? review("invalid_proof") : invalid;
  }
  const { data: seat, error } = await db.rpc("challenge_vip_seat", { p_rid: rid, p_date: date }).maybeSingle<Seat>();
  if (error) throw Error("VIP lookup failed");
  if (!seat) {
    if (action === "paid") return review("unknown_seat");
    if (action === "ready") console.warn("[vip] readiness failed", "seat_missing");
    return action === "ready" ? { ok: true, ready: false } : { ok: true, link: null };
  }
  if (action === "link") {
    // A new opt-in with the same email has an alias, never this payment's rid.
    const result = await db.from("challenge_vip").select("token").eq("rid", rid).eq("day2_id", seat.day2_id)
      .is("refunded_at", null).not("zoom_url", "is", null).maybeSingle();
    if (result.error) throw Error("VIP lookup failed");
    return { ok: true, link: result.data ? "/vip/" + result.data.token + "/zoom" : null };
  }
  const meeting_id = process.env.CHALLENGE_VIP_MEETING_ID;
  const open = Date.parse(seat.day2_start) > Date.now();
  const configured = meeting_id && /^\d{9,11}$/.test(meeting_id) && postmarkConfigured()
    && !!process.env.BMS_OPS_URL && !!process.env.LARRY_BRIDGE_SECRET && contentReady(process.env);
  if (action === "ready") {
    if (!configured || !open || seat.purchased) {
      console.warn("[vip] readiness failed", !meeting_id || !/^\d{9,11}$/.test(meeting_id) ? "meeting_id"
        : !postmarkConfigured() ? "postmark" : !process.env.BMS_OPS_URL ? "ops_url"
        : !process.env.LARRY_BRIDGE_SECRET ? "bridge" : !configured ? "content"
        : !open ? "cutoff" : "purchased");
      return { ok: true, ready: false };
    }
    try { await checkOccurrence(meeting_id, seat.starts_at); }
    catch (error) {
      console.warn("[vip] readiness failed", "zoom_occurrence");
      throw error;
    }
    return { ok: true, ready: true };
  }
  // The RPC serializes retries by payment ID before acting on these reasons.
  // Even a late retry of a successful payment preserves its original receipt.
  const purchaseReceipt = async (values: object) => {
    const result = await record(values);
    // The RPC acknowledges duplicate charges and refund tombstones as well.
    // On a retry only the original active payment can repeat its analytics UUID.
    const receipt = await db.from("challenge_vip").select("payment_id").eq("payment_id", id)
      .eq("rid", rid).eq("day2_id", seat.day2_id).eq("cents", cents)
      .is("refunded_at", null).is("needs_refund", null).maybeSingle();
    if (receipt.error) console.error("[vip] Purchase analytics receipt lookup failed", id);
    return result.handled && receipt.data ? { ...result, purchased: true } : result;
  };
  if (seat.purchased) return purchaseReceipt({ needs_refund: "duplicate" });
  if (!open) return review("late_payment");
  if (typeof email !== "string" || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)
    || typeof name !== "string" || name.length > 120 ||
    email.toLowerCase() === process.env.RECALL_ZOOM_EMAIL?.toLowerCase()) return review("invalid_buyer");
  if (!configured) return review("unavailable");
  return purchaseReceipt({ meeting_id, day2_id: seat.day2_id, day2: seat.day2, starts_at: seat.starts_at, event_id: seat.event_id,
    rid, seat_date: date, email, buyer: name.trim().replace(/\s+/g, " "), cents });
}

export async function vipQueue(db: SupabaseClient) {
  const { data, error } = await db.from("challenge_vip").select("payment_id")
    .lte("due_at", iso()).or("lease_until.is.null,lease_until.lt." + iso()).order("due_at").limit(20);
  if (error) throw Error("VIP queue unavailable");
  const results = await Promise.allSettled(data.map(row => fulfillVip(db, row.payment_id)));
  return { checked: results.length, failed: results.filter(r => r.status === "rejected").length };
}

// Manual backfill for MAR-102. A delivered welcome that already included the
// guide marked it sent in the same update. Never replay the welcome itself.
export async function sendMissingGuide(db: SupabaseClient, id: string, api = services) {
  if (!guideReady()) return "unavailable";
  const { data, error } = await db.from("challenge_vip").update({ guide: "reserved" })
    .eq("payment_id", id).eq("welcome", "sent").is("guide", null).is("needs_refund", null)
    .is("refunded_at", null).select("email,token").maybeSingle();
  if (error) throw Error("VIP guide claim failed");
  if (!data) return "skipped";
  const result = await api.mail({ to: data.email, ...vipGuideEmail(data.token) }).catch(() => null);
  if (!result?.ok) {
    await alertOnce(db, id, "Check guide delivery", api.notice);
    return "reserved";
  }
  const saved = await db.from("challenge_vip").update({ guide: "sent" }).eq("payment_id", id).eq("guide", "reserved");
  if (saved.error) throw Error("Confirm VIP guide delivery manually");
  return "sent";
}
