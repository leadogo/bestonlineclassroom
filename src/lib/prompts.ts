// Katherine's timed lines and the per-viewer "book now" row (phase 6.4), and Kaitlyn's one timed line, the link at the
// pitch minute (Kevin posted it by hand at minute 75 on 46 nights). The heartbeat calls this on the room's clock; a
// prompt posts once per session (prompt_posts) and only while its switch is on.
import { KAITLYN } from "./chat.ts";
import { db } from "./db.ts";
import type { EventRow } from "./events.ts";
import { KATHERINE } from "./katherine.ts";
import { scheduleOf, sessionFor } from "./daily-schedule.ts";
import { chatLink, KAI_R } from "./recorded-events.ts";

export type PromptEvent = Pick<EventRow, "id" | "slug" | "timezone" | "start_time" | "video_seconds" | "days"
  | "katherine_enabled" | "prompts" | "cta_prompt_minutes" | "cta_at_seconds" | "cta_href" | "kaitlyn_mode">;

const lastCheck = new Map<string, number>();

/** Reconstruct the same scheduled start as the room, never from a heartbeat offset. */
export function kaitlynLinkLine(event: PromptEvent, sessionDate: string): string | null {
  const session = event.slug === KAI_R ? sessionFor(scheduleOf(event), sessionDate) : null;
  const href = chatLink(event, session?.start);
  return href ? `Here's the link William's talking about 🙌 ${href}` : null;
}

/** Posts every prompt whose minute has come and has not been posted for this session. Cheap: one read per event every 10 s at most. */
export async function postDuePrompts(event: PromptEvent, sessionDate: string, offsetSeconds: number): Promise<number> {
  const kaitlyn = Boolean(event.kaitlyn_mode && event.kaitlyn_mode !== "off");
  if (!event.katherine_enabled && !kaitlyn) return 0;
  const key = `${event.id}:${sessionDate}`;
  const now = Date.now();
  if ((lastCheck.get(key) ?? 0) > now - 10_000) return 0;
  lastCheck.set(key, now);
  const minute = Math.floor(offsetSeconds / 60);
  const due: Array<{ minute: number; kind: "text" | "cta" | "kaitlyn"; text: string; author: string }> = [];
  const pitch = event.cta_at_seconds !== null ? Math.floor(event.cta_at_seconds / 60) : null;
  if (event.katherine_enabled) {
    for (const p of event.prompts ?? []) if (typeof p?.minute === "number" && p.minute <= minute && p.minute >= minute - 3 && p.text) due.push({ minute: p.minute, kind: "text", text: String(p.text).slice(0, 500), author: KATHERINE });
    if (pitch !== null && event.cta_href) {
      for (const m of event.cta_prompt_minutes ?? [0, 3, 8, 15]) { const at = pitch + m; if (at <= minute && at >= minute - 3) due.push({ minute: at, kind: "cta", text: m === 0 ? "This is the part where people book their call. The button below is yours, with your details already filled in." : "Still deciding? Your booking button is below, your name and number already on it.", author: KATHERINE }); }
    }
  }
  const link = kaitlyn ? kaitlynLinkLine(event, sessionDate) : null;
  if (link && pitch !== null && pitch <= minute && pitch >= minute - 3) due.push({ minute: pitch, kind: "kaitlyn", text: link, author: KAITLYN });
  let posted = 0;
  for (const d of due) {
    const { error } = await db().from("prompt_posts").insert({ event_id: event.id, session_date: sessionDate, minute: d.minute, kind: d.kind });
    if (error) continue; // already posted (primary key), or a race the other request won
    const ins = await db().from("chat_messages").insert({ event_id: event.id, session_date: sessionDate, team_member_id: null, author_name: d.author, role: "moderator", body: d.text, offset_seconds: d.minute * 60, mentions: [], mention_names: [], kind: d.kind });
    if (!ins.error) posted += 1;
  }
  return posted;
}
