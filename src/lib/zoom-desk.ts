import type { SupabaseClient } from "@supabase/supabase-js";
import { pageAll } from "./db.ts";
import { challengeDay } from "./challenge-booking.ts";
import { AILG_LIVE, CHALLENGE, type LiveSlug } from "./live-events.ts";
import { botReady, canPreview, controlSession, inWindow } from "./live-control.ts";
import { controlPitch, pitchMessage } from "./live-pitch.ts";
import { postOnce, recall, type Env } from "./recall.ts";

type Post = { posted_at: string; message: string };
type State = { kaitlyn_present: boolean | null; kaitlyn_checked_at: string | null; kaitlyn_stopped: boolean };

function links(event: LiveSlug, env: Env, day: string, directoryDay?: string) {
  const options: { key: string; label: string; message: string }[] = [];
  if (env.live_sends_enabled !== "1") return options;
  // AILG's normal pitch requires the provisioned AC trigger. Keep a public-only path during the pause.
  if (event === CHALLENGE || (event === AILG_LIVE && !env.AILG_L_PITCH_TAG)) {
    const term = event === CHALLENGE ? challengeDay(day, directoryDay) : undefined;
    options.push({ key: "pitch", label: controlPitch(event, env).label, message: pitchMessage(event, env, term)! });
  }
  for (const key of ["replay", "workbook"]) {
    const raw = env[`${event.replace("-", "_")}_${key}_URL`.toUpperCase()];
    if (!raw || !/^https:\/\//.test(raw) || !URL.canParse(raw) || /[\s<>\\]/.test(raw)) continue;
    const url = new URL(raw);
    if (!url.username && !url.password) options.push({ key, label: "Post " + key, message: `Here's the ${key} link: ${url.href}` });
  }
  return options;
}

export async function zoomDesk(db: SupabaseClient, event: LiveSlug, session: NonNullable<Awaited<ReturnType<typeof controlSession>>>, now: Date, env: Env) {
  const { bot, start, end, eventId, day } = session;
  const { data } = await db.from("live_sessions").select("kaitlyn_present,kaitlyn_checked_at,kaitlyn_stopped")
    .eq("event_id", eventId).eq("session_date", day).maybeSingle<State>();
  const posts = bot ? await pageAll<Post>((from, to) => db.from("kaitlyn_zoom_posts").select("message,posted_at")
    .eq("bot_id", bot).not("posted_at", "is", null).order("posted_at").order("key").range(from, to)).catch(() => null) : [];
  const recent = data?.kaitlyn_checked_at && +now - Date.parse(data.kaitlyn_checked_at) < 125_000;
  const present = +now < start - 600_000 || +now >= end ? null
    : data?.kaitlyn_stopped ? false : recent ? data.kaitlyn_present : +now >= start ? false : null;
  return { present, posts, links: present && botReady(bot, env) ? links(event, env, day, session.directoryDay) : [] };
}

export async function postLink(db: SupabaseClient, role: string | undefined, event: string, date: string, key: string,
  message: string, env: Env = process.env, now = new Date(), send = fetch) {
  if (!date || !canPreview(role, event, date)) return "Access denied.";
  const session = await controlSession(db, date, now, event);
  if (!session?.bot || !inWindow(session, now)) return "Kaitlyn is unavailable.";
  const desk = await zoomDesk(db, event, session, now, env);
  const link = desk?.links.find(item => item.key === key && item.message === message);
  if (!link) return "Refresh and confirm the link again.";
  try {
    await postOnce(db, recall(env, send), session.bot, key, link.message);
    return "Posted in Zoom chat.";
  } catch { return "Post unconfirmed or already requested. Check Zoom and paste manually if needed."; }
}
