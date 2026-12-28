import { db, pageAll } from "./db.ts";
import { AILG_LIVE, CHALLENGE, KAI_LIVE, liveEventsEnabled } from "./live-events.ts";
import { recall, type Env } from "./recall.ts";
import { CHAT_CHANNEL, postNotice } from "./slack.ts";

export const zoomRooms = [AILG_LIVE, KAI_LIVE, CHALLENGE];
type Room = {
  event_id: string; session_date: string; starts_at: string; ends_at: string;
  zoom_starts_at: string | null; zoom_ends_at: string | null; status: string;
  event: { slug: string; zoom_webinar_id: string };
  kaitlyn_bot_id: string | null; kaitlyn_claimed_at: string | null; kaitlyn_stopped: boolean;
};

export async function runZoomBots(env: Env = process.env, connect = db, send = fetch, notify = postNotice, now = Date.now()) {
  if (!liveEventsEnabled(env) || env.kaitlyn_zoom_enabled !== "1") return 0;
  const store = connect();
  const until = new Date(now + 600_000), at = new Date(now).toISOString();
  const rows = await pageAll<Room>((from, to) => store.from("live_sessions")
    .select("event_id,session_date,starts_at,ends_at,status,zoom_starts_at,zoom_ends_at,kaitlyn_bot_id,kaitlyn_claimed_at,kaitlyn_stopped,event:events!inner(slug,zoom_webinar_id)")
    .eq("event.join_mode", "zoom").in("event.slug", zoomRooms).neq("status", "Vacation")
    .or(`ends_at.gt.${at},zoom_ends_at.gt.${at}`)
    .or(`starts_at.lte.${until.toISOString()},zoom_starts_at.lte.${until.toISOString()}`).order("event_id").order("session_date").range(from, to)
    .overrideTypes<Room[], { merge: false }>());
  let checked = 0;
  await Promise.all(rows.map(async row => {
    const { slug, zoom_webinar_id: webinar } = row.event;
    const start = Date.parse(row.zoom_starts_at ?? row.starts_at);
    const end = Date.parse(row.zoom_ends_at ?? row.ends_at);
    if (!zoomRooms.includes(slug) || !/^\d{9,11}$/.test(webinar) || row.status === "Vacation" || row.kaitlyn_stopped
      || !(start <= +until && now < end)) return;
    const update = (values: object) => store.from("live_sessions").update(values)
      .eq("event_id", row.event_id).eq("session_date", row.session_date).neq("status", "Vacation").eq("kaitlyn_stopped", false);
    let id = row.kaitlyn_bot_id;
    if (!id && row.kaitlyn_claimed_at && now - Date.parse(row.kaitlyn_claimed_at) < 60_000) return;
    let present: boolean | null = false;
    try {
      const api = recall(env, send);
      if (!id) {
        if (row.kaitlyn_claimed_at) throw Error("Unconfirmed join");
        // Invalid configuration can be corrected on the next minute tick. Only claim just before sending.
        const create = api.prepareJoin(webinar);
        const claim = await update({ kaitlyn_claimed_at: at }).is("kaitlyn_claimed_at", null).is("kaitlyn_bot_id", null)
          .or(`zoom_starts_at.lte.${until.toISOString()},and(zoom_starts_at.is.null,starts_at.lte.${until.toISOString()})`).select("event_id");
        if (claim.error) throw Error("Zoom reservation failed");
        if (!claim.data.length) return;
        id = await create();
        const saved = await update({ kaitlyn_bot_id: id }).is("kaitlyn_bot_id", null).select("event_id");
        if (!saved.data?.length) {
          await api.leave(id);
          throw Error("Cannot bind bot");
        }
      }
      const code = await api.status(id);
      if (code === "in_call_recording" || code === "in_call_not_recording") present = true;
      else if (now < start && ["ready", "joining_call", "in_waiting_room"].includes(code ?? "")) present = null;
    } catch { /* A failed lookup must clear green. Never retry an ambiguous create. */ }
    checked++;
    const state = await update({ kaitlyn_present: present, kaitlyn_checked_at: at, ...(present ? { kaitlyn_alerted: false } : {}) });
    if (state.error) throw Error("Cannot save Zoom status");
    if (present !== false) return;
    const alert = await update({ kaitlyn_alerted: true }).eq("kaitlyn_alerted", false).select("event_id");
    if (alert.error) throw Error("Cannot reserve alert");
    if (!alert.data.length) return;
    const result = await notify(CHAT_CHANNEL, { kind: "alert", headline: "Kaitlyn not in room",
      note: `${slug} · ${row.session_date}. Check Zoom and paste the link manually` });
    if (!result.ok) {
      await update({ kaitlyn_alerted: false });
      throw Error("Zoom alert failed");
    }
  }));
  return checked;
}
