import type { SupabaseClient } from "@supabase/supabase-js";
import { CHALLENGE_NAME } from "./live-events.ts";
import { recall, type Env } from "./recall.ts";
import { escapeMrkdwn, postNotice } from "./slack.ts";
import { vipSeries, vipZoom, type Meeting } from "./vip-zoom.ts";

type Room = Meeting & {
  starts_at: string; claimed_at: string | null; kaitlyn_bot_id: string | null;
  session: { kaitlyn_stopped: boolean; status: string };
};

// Staff join under their own approved identity. The webinar's panelist URL
// and the buyer's registration never cross over into this meeting.
export async function vipHosts(db: SupabaseClient, env: Env = process.env, send = fetch, now = Date.now(), notify = postNotice) {
  // Match vip_zoom_room in 079. With 081 the room opens to Recall at
  // 8:20 PM ET (ten minutes early) and closes at 9 PM ET, exclusive.
  const minute = 60_000;
  const rooms = () => db.from("challenge_vip_rooms");
  const { data, error } = await rooms()
    .select("meeting_id,occurrence_id,starts_at,claimed_at,kaitlyn_bot_id,session:live_sessions!inner(kaitlyn_stopped,status)")
    .eq("stopped", false).gt("starts_at", new Date(now - vipSeries.duration * minute).toISOString())
    .lte("starts_at", new Date(now + 10 * minute).toISOString()).overrideTypes<Room[], { merge: false }>();
  if (error) throw Error("VIP rooms unavailable");
  const results = await Promise.allSettled(data.map(async room => {
    const update = (values: object) => rooms().update(values).eq("occurrence_id", room.occurrence_id).eq("stopped", false);
    // An earlier creation may have succeeded outside the database. Stop and
    // claim the alert together, only if the bot still has no saved ID.
    if (room.claimed_at && !room.kaitlyn_bot_id) {
      const claim = await update({ stopped: true, alert_claimed_at: new Date(now).toISOString() })
        .eq("claimed_at", room.claimed_at).is("kaitlyn_bot_id", null).is("alert_claimed_at", null).select("occurrence_id");
      if (claim.error) throw Error("VIP bot alert claim failed");
      if (!claim.data.length) return;
      const notice = await notify("C087WRUKNBB", {
        kind: "alert", headline: `Check Kaitlyn’s ${CHALLENGE_NAME} VIP bot in Recall`,
        note: "Creation unconfirmed for occurrence " + escapeMrkdwn(room.occurrence_id) + ". Automatic joins stopped",
      }).catch(() => null);
      if (!notice?.ok) console.error("[vip] Bot alert unconfirmed", room.occurrence_id);
      return;
    }
    const buyer = await db.from("challenge_vip").select("payment_id").eq("occurrence_id", room.occurrence_id)
      .is("refunded_at", null).limit(1);
    if (buyer.error) throw Error("VIP roster unavailable");
    const api = recall(env, send);
    if (!buyer.data.length || room.session.kaitlyn_stopped || room.session.status === "Vacation") {
      if (room.kaitlyn_bot_id) {
        await api.leave(room.kaitlyn_bot_id);
        if ((await update({ stopped: true })).error) throw Error("VIP removal unconfirmed");
      }
      return;
    }
    if (room.kaitlyn_bot_id) return;
    const email = env.RECALL_ZOOM_EMAIL?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error("Missing VIP staff identity");
    const zoom = vipZoom(env, send);
    if ((await zoom.occurrence(room.starts_at)).occurrence_id !== room.occurrence_id) throw Error("VIP time changed");
    const link = await zoom.registration(room, { email, buyer: "Kaitlyn", zoom_id: null }).approve(async () => {});
    const create = recall({ ...env, RECALL_PANELIST_URLS: JSON.stringify({ [room.meeting_id]: link }) }, send)
      .prepareJoin(room.meeting_id, true);
    const claim = await update({ claimed_at: new Date(now).toISOString() }).is("claimed_at", null).select("occurrence_id");
    if (claim.error) throw Error("Cannot reserve VIP bot");
    if (!claim.data.length) return;
    const id = await create();
    const saved = await update({ kaitlyn_bot_id: id }).is("kaitlyn_bot_id", null).select("occurrence_id");
    if (!saved.data?.length) {
      await api.leave(id);
      throw Error("Cannot bind VIP bot");
    }
  }));
  return { failed: results.filter(r => r.status === "rejected").length };
}
