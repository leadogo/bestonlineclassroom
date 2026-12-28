import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { UUID_RE } from "./registrants.ts";
import { postmarkConfigured, sendEmail } from "./postmark.ts";
import { postNotice } from "./slack.ts";
import { contentReady, recordings, vipEmail, vipHeadline, type Access } from "./vip-assets.ts";
import { vipZoom } from "./vip-zoom.ts";

type Effect = "welcome" | "recordings" | "sale" | "refund";
type Seat = { day2_id: string; event_id: string; day2: string; starts_at: string; purchased: boolean };
type Receipt = Access & { occurrence_id: string | null } & Record<Effect, string | null> & {
  email: string; zoom_id: string | null; refunded_at: string | null; cancelled_at: string | null;
};
const services = { zoom: vipZoom, mail: sendEmail, notice: postNotice };
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();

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
    if (row[key]) throw Error("Reconcile reserved VIP delivery");
    const claim = edit({ [key]: "reserved" }).is(key, null);
    if (key !== "refund") claim.is("refunded_at", null);
    if ((await claim.select("payment_id").single()).error) throw Error("VIP claim lost");
    const result = key === "welcome" || key === "recordings"
      ? await api.mail({ to: row.email, ...vipEmail(row, key === "recordings") })
      : await api.notice("C087WRUKNBB", { kind: "receipt", emoji: key === "sale" ? "💰" : "↩️",
        headline: vipHeadline(row, key === "refund") });
    if (!result.ok) {
      if (result.error === "not_configured" || ("code" in result && result.code)) await save({ [key]: null });
      throw Error("VIP delivery unconfirmed");
    }
    await save({ [key]: "sent" });
  };

  let due: string | null = iso(60000);
  try {
    if (row.refunded_at) {
      if (!row.cancelled_at) {
        if (row.occurrence_id) {
          await api.zoom().registration({ meeting_id: row.meeting_id, occurrence_id: row.occurrence_id }, row).cancel();
        }
        await save({ cancelled_at: iso() });
      }
      await once("refund");
      due = null;
    } else {
      if (!row.zoom_url) {
        const zoom = api.zoom();
        const room = await zoom.occurrence(row.starts_at);
        if (room.meeting_id !== row.meeting_id || (row.occurrence_id && room.occurrence_id !== row.occurrence_id)) {
          throw Error("VIP schedule changed");
        }
        // Pin the occurrence before the first external write. A refund can then
        // cancel even when Zoom accepted the request but its response was lost.
        await save({ occurrence_id: room.occurrence_id }, true);
        const url = await zoom.registration(room, row).approve(zoom_id => save({ zoom_id }, true));
        await save({ zoom_url: url }, true);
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
      if (email.status === "rejected" || slack.status === "rejected") throw Error("VIP fulfillment incomplete");
      due = email.value;
    }
  } finally {
    // Never overwrite a concurrent refund's immediate due time with Day 2.
    const finish = edit({ worker: null, lease_until: null, due_at: due });
    if (!row.refunded_at) finish.is("refunded_at", null);
    const result = await finish.select("payment_id");
    if (result.error) throw Error("VIP release failed");
    if (!result.data.length && !row.refunded_at) await save({ worker: null, lease_until: null, due_at: iso() });
  }
}

export async function vipRequest(db: SupabaseClient, input: Record<string, unknown>) {
  const { action, rid, date, id, name, email, cents } = input;
  const invalid = { ok: false };
  if ((action === "paid" || action === "refund") && (typeof id !== "string" || !/^pay_[\w]{1,100}$/.test(id))) return invalid;
  async function record(purchase: object | null) {
    const result = await db.rpc("record_challenge_vip", {
      p_payment: id, p_purchase: purchase, p_known: input.known === true,
    });
    if (result.error) throw Error("VIP receipt unavailable");
    if (result.data) await fulfillVip(db, String(id));
    return { ok: true, handled: result.data === true };
  }
  if (action === "refund") return record(null);
  if (typeof rid !== "string" || !UUID_RE.test(rid) || typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date)) return invalid;
  if (action === "paid") {
    const saved = await db.from("challenge_vip").select("payment_id").eq("payment_id", id).maybeSingle();
    if (saved.error) throw Error("VIP lookup failed");
    if (saved.data) {
      await fulfillVip(db, String(id));
      return { ok: true };
    }
  }
  const { data: seat, error } = await db.rpc("challenge_vip_seat", { p_rid: rid, p_date: date }).maybeSingle<Seat>();
  if (error || !seat) throw Error("Unknown VIP seat");
  if (action === "link") {
    // A new opt-in with the same email has an alias, never this payment's rid.
    const result = await db.from("challenge_vip").select("token").eq("rid", rid).eq("day2_id", seat.day2_id)
      .is("refunded_at", null).not("zoom_url", "is", null).maybeSingle();
    if (result.error) throw Error("VIP lookup failed");
    return { ok: true, link: result.data ? "/vip/" + result.data.token + "/zoom" : null };
  }
  if (action === "ready") {
    const ready = !seat.purchased && Date.parse(seat.starts_at) > Date.now() && postmarkConfigured()
      && !!process.env.BMS_OPS_URL && !!process.env.LARRY_BRIDGE_SECRET && contentReady(process.env);
    if (ready) await vipZoom().occurrence(seat.starts_at);
    return { ok: true, ready };
  }
  if (action !== "paid" || typeof email !== "string" || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)
    || typeof name !== "string" || name.length > 120 || (cents !== 2997 && cents !== 0)) return invalid;
  if (!contentReady(process.env) || Date.parse(seat.starts_at) <= Date.now()
    || email.toLowerCase() === process.env.RECALL_ZOOM_EMAIL?.toLowerCase()) throw Error("VIP unavailable");
  const meeting_id = process.env.CHALLENGE_VIP_MEETING_ID;
  if (!meeting_id || !/^\d{9,11}$/.test(meeting_id)) throw Error("VIP meeting missing");
  return record({ meeting_id, day2_id: seat.day2_id, day2: seat.day2, starts_at: seat.starts_at, event_id: seat.event_id,
    rid, seat_date: date, email, buyer: name.trim().replace(/\s+/g, " "), cents });
}

export async function vipQueue(db: SupabaseClient) {
  const { data, error } = await db.from("challenge_vip").select("payment_id")
    .lte("due_at", iso()).or("lease_until.is.null,lease_until.lt." + iso()).order("due_at").limit(20);
  if (error) throw Error("VIP queue unavailable");
  const results = await Promise.allSettled(data.map(row => fulfillVip(db, row.payment_id)));
  return { checked: results.length, failed: results.filter(r => r.status === "rejected").length };
}
