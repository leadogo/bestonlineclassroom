import { offDays } from "@/lib/off-days";
import { LIVE_SLUG_FILTER } from "@/lib/events";
import { after } from "next/server";
import { db } from "@/lib/db";
import { moveIn, reportRoomJoin, roomDateFor, type Movable } from "@/lib/move-in";
import { tagNow } from "@/lib/tagging";
import { TOKEN_RE } from "@/lib/registrants";
import { INTEL_CHANNEL, postNotice } from "@/lib/slack";
import { joinClickNotice } from "@/lib/notices";
import { scheduleOf, sessionFor } from "@/lib/daily-schedule";

export const dynamic = "force-dynamic";

/** POST { token, kind? } (a beacon): the CTA click per registrant per session, live or replay. */
export async function POST(request: Request) {
  let token = "";
  let kind = "live";
  try {
    const b = (await request.json()) as { token?: string; kind?: string };
    token = String(b.token ?? "");
    kind = b.kind === "replay" ? "replay" : "live";
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!TOKEN_RE.test(token)) return new Response(null, { status: 400 });
  const reg = await db().from("registrants").select("id, session_date, first_name, phone, source, event_id, token, site_registration_id, room_join_reported_at, event:events!inner(cta_label, timezone, start_time, video_seconds, days)").eq("token", token).not("event.slug", "in", LIVE_SLUG_FILTER).maybeSingle();
  if (reg.error || !reg.data) return new Response(null, { status: 404 });
  const registrantId = reg.data.id;
  const now = new Date().toISOString();
  // A click is a person (SPEC-link-opens.md, B): a row the render did not move (a scanner-looking open) becomes tonight's on the click, and the click lands under tonight.
  const sched = reg.data.event as unknown as { timezone: string; start_time: string; video_seconds: number | null; days: number[] } | null;
  const { date, behind } = kind === "live" && sched ? roomDateFor(scheduleOf(sched, await offDays()), reg.data.session_date as string) : { date: reg.data.session_date as string, behind: false };
  const me = reg.data as unknown as Movable;
  if (behind && (await moveIn(me, date))) after(() => reportRoomJoin(me, date));
  // A second tap tonight is the same click: the intel line posts once per registrant per session (review of Oct 26 2026).
  const prior = await db().from("attendance").select("cta_clicked_at").eq("registrant_id", reg.data.id).eq("session_date", date).eq("kind", kind).maybeSingle();
  const alreadyClicked = Boolean(prior.data?.cta_clicked_at);
  const { error } = await db()
    .from("attendance")
    .upsert({ registrant_id: reg.data.id, session_date: date, kind, cta_clicked_at: now, last_seen_at: now }, { onConflict: "registrant_id,session_date,kind", ignoreDuplicates: false });
  if (error) return new Response(null, { status: 500 });
  after(() => tagNow(registrantId, "clicked_offer"));
  // The intel channel hears about it within the minute: who, their phone, how far into the session, which click of the night.
  const ev = reg.data.event as unknown as { cta_label: string | null; timezone: string; start_time: string; video_seconds: number | null; days: number[] } | null;
  if (reg.data.source !== "test" && ev && !alreadyClicked) {
    const r = reg.data;
    after(async () => {
      const session = sessionFor(scheduleOf(ev), date);
      const secs = session ? Math.max(0, Math.floor((Date.now() - session.start.getTime()) / 1000)) : 0;
      const at = `${Math.floor(secs / 3600)}:${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}`;
      const n = await db().from("attendance").select("registrant_id, registrant:registrants!inner(event_id)", { count: "exact", head: true }).eq("session_date", date).eq("kind", "live").not("cta_clicked_at", "is", null).eq("registrant.event_id", r.event_id);
      const nth = n.count ?? 0;
      await postNotice(INTEL_CHANNEL, joinClickNotice({ name: r.first_name, phone: r.phone, label: ev.cta_label, at, replay: kind === "replay", nth }));
    });
  }
  return new Response(null, { status: 204 });
}
