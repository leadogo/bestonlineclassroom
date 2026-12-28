import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pageAll } from "./db.ts";
import { AILG_LIVE, CHALLENGE, KAI_LIVE, liveEventsEnabled, type LiveSlug } from "./live-events.ts";
import { controlPitch, joinField, pitchTag } from "./live-pitch.ts";
import { kaiControlEnabled } from "./switches.ts";
import { recallReady } from "./recall.ts";
import { UUID_RE } from "./registrants.ts";
import { toE164 } from "./sms-opt-out.ts";

type Env = Record<string, string | undefined>;
type Visit = {
  participant_key: string;
  registrant_id: string | null;
  kind: "join" | "leave";
  received_at: string;
};
type Seat = { id: string; email: string | null; token: string; phone: string | null; sms_consent: boolean | null; blocked_at: string | null };
type Occurrence = {
  event_id: string; session_date: string; starts_at: string; ends_at: string;
  kaitlyn_bot_id: string | null; status?: string; zoom_starts_at?: string | null; zoom_ends_at?: string | null;
};

export function canRemove(role: string | undefined, event: string, date: unknown, env: Env = process.env): event is LiveSlug {
  if (role !== "admin" || !liveEventsEnabled(env) || env.live_control_enabled !== "1") return false;
  if (event !== AILG_LIVE && !(event === CHALLENGE && env.challenge_live_enabled === "1") && !(event === KAI_LIVE && kaiControlEnabled(env))) return false;
  if (date === undefined) return true;
  return typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
}

export function canPreview(role: string | undefined, event: string, date: unknown, env: Env = process.env): event is LiveSlug {
  return canRemove(role, event, date, env) && (event !== CHALLENGE || env.kaitlyn_zoom_enabled === "1");
}

// The desk follows Zoom even when the advertised time moves. Keep the session
// available through end + 60 minutes, including when opening the undated URL.
export async function controlSession(db: SupabaseClient, date: string | undefined, now: Date, event: LiveSlug = AILG_LIVE) {
  const query = db.from("live_sessions").select("event_id,session_date,starts_at,ends_at,status,zoom_starts_at,zoom_ends_at,kaitlyn_bot_id,event:events!inner(slug)")
    .eq("event.slug", event).eq("event.join_mode", "zoom");
  if (date) query.eq("session_date", date);
  const { data, error } = await query.overrideTypes<Occurrence[], { merge: false }>();
  if (error) throw new Error("Session lookup failed");
  return data.filter(row => row.status !== "Vacation").map(row => ({
    eventId: row.event_id, day: row.session_date, bot: row.kaitlyn_bot_id,
    start: Date.parse(row.zoom_starts_at ?? row.starts_at), end: Date.parse(row.zoom_ends_at ?? row.ends_at),
  })).sort((a, b) => a.start - b.start).find(row => date ? row.day === date : row.end + 60 * 60_000 >= +now);
}

// MAR-42 / 068. Oldest first, so the final row for a connection wins.
// 'leave' sorts after 'join' on a Zoom timestamp tie. Arrival time is only for display.
async function attendance(db: SupabaseClient, eventId: string, date: string) {
  const rows = await pageAll<Visit>((from, to) => db.from("live_attendance_events")
    .select("participant_key, registrant_id, kind, received_at")
    .eq("event_id", eventId).eq("session_date", date)
    .order("occurred_at").order("event_ts").order("kind").order("id").range(from, to));
  const latest = new Map<string, Visit>();
  const seen = new Set<string>();
  let lastDelivery = 0;
  for (const row of rows) {
    latest.set(row.participant_key, row);
    if (row.registrant_id) seen.add(row.registrant_id);
    lastDelivery = Math.max(lastDelivery, Date.parse(row.received_at));
  }
  const present = new Set<string>();
  for (const row of latest.values()) {
    if (row.kind === "join" && row.registrant_id) present.add(row.registrant_id);
  }
  return { seen, present, lastDelivery };
}

export type Send = "booking" | "rejoin";
export type Operation = Send | "retryBooking" | "retryRejoin";
export type Confirmation = { scope: string; count: number };
export type Result = "tagged" | "skipped" | "error";
export type Recipient = { id: string; email: string; phone: string; token: string };
type Press = {
  action: Send | "remove"; actor_name: string; pressed_at: string; retry: boolean; confirmed: number;
  results: { registrant_id: string; result: Result | null }[];
  chat: "posted" | "removed" | "failed" | "off" | null;
};
type Session = NonNullable<Awaited<ReturnType<typeof controlSession>>>;
export const inWindow = (s: Session, now: Date) => +now >= s.start - 30 * 60_000 && +now <= s.end + 60 * 60_000;

// Main configures these only after provisioning the MAR-43 automations.
export function trigger(action: Send, env: Env, event: LiveSlug = AILG_LIVE) {
  if (action === "booking") return pitchTag(event, env);
  if (event === KAI_LIVE) {
    if (!pitchTag(event, env)) return null;
    const tag = env.KAI_REJOIN_TAG;
    return joinField(event, env) && tag && /^kail_[a-z0-9_-]+$/.test(tag)
      && !["kail_pitch", "kail_registered"].includes(tag) ? tag : null;
  }
  const tag = env.AILG_L_REJOIN_TAG;
  return tag && /^ailg-l_[a-z0-9_-]+$/.test(tag) && !["ailg-l_pitch", "ailg-l_registered"].includes(tag) ? tag : null;
}

export function botReady(bot: string | null, env: Env, remove = false) {
  return !!bot && UUID_RE.test(bot) && recallReady(env, remove);
}

export async function loadControl(db: SupabaseClient, date: string | undefined, optOuts: () => Promise<Set<string>>,
  now = new Date(), env: Env = process.env, event: LiveSlug = AILG_LIVE) {
  if (event === KAI_LIVE && !kaiControlEnabled(env)) return null;
  const session = await controlSession(db, date, now, event);
  if (!session) return null;
  const { eventId, day, start, end } = session;
  const presses = await pageAll<Press>((from, to) => db.from("live_control_presses")
    .select("action, actor_name, pressed_at, confirmed, retry, chat, results:live_control_results(registrant_id,result)")
    .eq("event_id", eventId).eq("session_date", day).order("pressed_at", { ascending: false }).order("id").range(from, to));
  const history = presses.map(({ results, ...entry }) => ({
    ...entry, accepted: results.filter(x => x.result === "tagged").length,
    errors: results.filter(x => x.result === "error").length,
    pending: results.filter(x => x.result === null).length,
  }));
  const pitch = controlPitch(event, env);
  const bot = botReady(session.bot, env);
  // A failed create must not disable an otherwise configured AILG audience send.
  const failedJoin = event === AILG_LIVE && !pitch.chatOnly && !session.bot && env.kaitlyn_zoom_enabled === "1"
    && (await db.from("live_sessions").select("kaitlyn_present").eq("event_id", eventId)
      .eq("session_date", day).maybeSingle()).data?.kaitlyn_present === false;
  const ac = !!env.ACTIVECAMPAIGN_API_URL && !!env.ACTIVECAMPAIGN_API_KEY;
  const base = {
    date: day, start, end, checked: +now, history,
    sends: env.live_sends_enabled === "1" && env.zoom_attendance_enabled === "1",
    bot: botReady(session.bot, env, true),
    disabled: {
      booking: !pitch.link ? "checkout page not set"
        : pitch.chatOnly && history.some(p => p.action === "booking") ? "Chat post already requested."
        : !pitch.chatOnly && (!ac || !trigger("booking", env, event)) ? `ActiveCampaign ${pitch.noun.toLowerCase()} trigger not configured.`
        : !bot && !failedJoin ? `${pitch.noun} needs Kaitlyn connected to this session.` : null,
      rejoin: pitch.chatOnly ? "No-show texts are paused." : !ac || !trigger("rejoin", env, event) ? "ActiveCampaign no-show trigger not configured."
        : env.live_rejoin_enabled !== "1" ? "No-show texts off · 20-minute spacing applies." : null,
    },
  };
  const empty = { room: null, booking: null, noShows: null, lastDelivery: null, keys: null };
  const targets: Record<Operation, Recipient[]> = { booking: [], rejoin: [], retryBooking: [], retryRejoin: [] };
  if (event === CHALLENGE) return { session, targets, view: { ...base, ...empty, sends: false, feed: inWindow(session, now) ? "zoom" as const : "outside" as const } };
  if (!inWindow(session, now)) return { session, targets, view: { ...base, ...empty, feed: "outside" as const } };

  const feed = env.zoom_attendance_enabled === "1" ? await attendance(db, eventId, day).catch(() => {
    console.error("[live-control] 068 attendance read failed", { eventId, day });
    return null;
  }) : null;
  if (feed && !feed.lastDelivery) return { session, targets, view: { ...base, ...empty, feed: "waiting" as const } };
  if (pitch.chatOnly && !feed) base.disabled.booking ??= "Waiting for Zoom attendance.";
  const status = feed
    ? { feed: "zoom" as const, room: feed.present.size, lastDelivery: feed.lastDelivery }
    : { feed: "clicks" as const, room: null, lastDelivery: null };

  try {
    const [seats, stopped, present] = await Promise.all([
      pageAll<Seat>((from, to) => db.from("registrants").select("id, email, phone, token, sms_consent, blocked_at")
        .eq("event_id", eventId).eq("session_date", day).neq("source", "test").order("id").range(from, to)),
      optOuts(),
      feed?.present ?? pageAll<{ registrant_id: string }>((from, to) => db.from("link_clicks").select("registrant_id")
        .eq("event_id", eventId).eq("session_date", day).eq("path", "zoom").eq("outcome", "live").eq("bot", false)
        .gte("at", new Date(start - 30 * 60_000).toISOString()).lte("at", now.toISOString())
        .order("id").range(from, to)).then(rows => new Set(rows.map(row => row.registrant_id))),
    ]);
    const early = feed && +now >= start && +now < start + 15 * 60_000;
    const phones = new Map(seats.map(s => [s.id, toE164(s.phone)]));
    const seen = new Set(Array.from(feed?.seen ?? [], id => phones.get(id)));
    for (const action of ["booking", "rejoin"] as const) {
      if (action === "rejoin" && !early) continue;
      // Newest first. A pending, skipped or tagged retry supersedes any older error.
      const latest = new Map<string, Result | null>();
      for (const p of presses) if (p.action === action) {
        for (const x of p.results) if (!latest.has(x.registrant_id)) latest.set(x.registrant_id, x.result);
      }
      const used = new Map(Array.from(latest.keys(), id => [phones.get(id), id]));
      const retry = action === "booking" ? "retryBooking" : "retryRejoin";
      for (const seat of seats) {
        const phone = phones.get(seat.id);
        if (!phone || !seat.email || seat.blocked_at || seat.sms_consent !== true || stopped.has(phone)
          || (used.has(phone) && used.get(phone) !== seat.id)) continue;
        if (latest.has(seat.id) && latest.get(seat.id) !== "error") continue;
        if (action === "booking" ? !present.has(seat.id) : seen.has(phone)) continue;
        targets[latest.has(seat.id) ? retry : action].push({ id: seat.id, email: seat.email, token: seat.token, phone });
        used.set(phone, seat.id);
      }
    }
    // Keep the confirmation across room churn, never across a change of
    // session, feed or operation. Only counts and a scope go to the browser.
    const confirmation = (op: Operation): Confirmation => ({
      scope: createHash("sha256").update(JSON.stringify([eventId, day, op, status.feed, session.bot,
        ...(event === KAI_LIVE ? [pitch.link, pitch.chatOnly, trigger("rejoin", env, event), joinField(event, env)] : [])])).digest("hex"),
      count: targets[op].length,
    });
    const keys = {
      booking: confirmation("booking"), rejoin: confirmation("rejoin"),
      retryBooking: confirmation("retryBooking"), retryRejoin: confirmation("retryRejoin"),
    };
    return { session, targets, view: { ...base, ...status, keys,
      booking: targets.booking.length, noShows: early ? targets.rejoin.length : null } };
  } catch {
    return { session, targets, view: { ...base, ...empty, ...status } };
  }
}
