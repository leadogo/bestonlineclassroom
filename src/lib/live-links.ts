import { queueLiveConfirmation, type DeferConfirmation } from "./mailer.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { liveEventsEnabled } from "./live-events.ts";
import { tryZoom, validZoomUrl, type ZoomClient } from "./zoom-registration.ts";
import { newToken, TOKEN_RE } from "./registrants.ts";
import { isCrawlerAgent, isScannerAgent } from "./scanner.ts";

export const joinOrigin = "https://join.bookmoreshowings.com";
export const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
};

export function onJoinHost(headers: Pick<Headers, "get">) {
  return /^join\.bookmoreshowings\.com\.?(?::\d+)?$/i.test(headers.get("host") ?? "");
}

export function linkUnavailable(request: Request, code: string) {
  if (!onJoinHost(request.headers) || !liveEventsEnabled() || !TOKEN_RE.test(code)) {
    return new Response("Not Found", { status: 404, headers: privateHeaders });
  }
  const h = request.headers;
  const agent = h.get("user-agent");
  // The scanner heuristic also matches Linux desktops. Honor an explicit user navigation there.
  const scanner = isScannerAgent(agent) && h.get("sec-fetch-user") !== "?1";
  if (request.method === "HEAD" || !agent || isCrawlerAgent(agent) || scanner || /bot|crawler|spider|preview|unfurl/i.test(agent) ||
      h.has("next-router-prefetch") || h.has("x-middleware-prefetch") ||
      ["purpose", "sec-purpose", "x-purpose"].some(key => /prefetch|preview|prerender/i.test(h.get(key) ?? ""))) {
    return new Response(null, { status: 204, headers: privateHeaders });
  }
}

type Seat = {
  seat_id: string; event_id: string; session_date: string; starts_at: string; ends_at: string;
  short_name: string; destination: string | null;
};

export async function linkSeat(db: SupabaseClient, code: string, zoom = false) {
  const result = await db.rpc("live_link", { p_token: code, p_zoom: zoom }).maybeSingle<Seat>();
  if (result.error) throw new Error("Session unavailable");
  const seat = result.data;
  return seat && { ...seat, ended: !(Date.parse(seat.ends_at) > Date.now()) };
}

export function nextSessionNote(startsAt: string, now = Date.now()) {
  const start = Date.parse(startsAt);
  const opens = start - 15 * 60_000;
  if (opens <= now) return null;
  const timeZone = "America/New_York";
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "long", day: "numeric" });
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  return `Your next session is ${day.format(start)} at ${time.format(start)} ET. Open this link again from ${time.format(opens)} ET.`;
}

export function joinMessage(state: "next" | "ended" | "pending" | "invalid" | "sent" | "unavailable") {
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: joinOrigin + "/?state=" + state } });
}

export async function joinLive(db: SupabaseClient, code: string, zoom: ZoomClient | null, defer?: DeferConfirmation) {
  const original = await linkSeat(db, code, true);
  if (!original) return joinMessage("invalid");

  // Only a human join can move into a later occurrence. Calendar reads never do.
  async function reseat(confirm = false) {
    const token = newToken();
    const result = await db.rpc("reseat_live_link", { p_token: code, p_new_token: token }).maybeSingle<Seat>();
    if (result.error) throw new Error("Session unavailable");
    if (confirm && result.data) queueLiveConfirmation(db, result.data.seat_id, token, defer);
    return result.data;
  }
  let seat = original.ended ? await reseat(true) : original;
  if (!seat) return joinMessage("next");
  if (!seat.destination) {
    const result = await tryZoom(db, zoom, seat.seat_id, 5000);
    if (result !== "ready") return joinMessage("pending");
    // Recheck access and read the committed URL, never the provider response.
    seat = original.ended ? await reseat() : await linkSeat(db, code, true);
    if (!seat) return joinMessage("invalid");
  }
  if (Date.parse(seat.ends_at) <= Date.now()) return joinMessage("ended");
  if (!validZoomUrl(seat.destination)) return joinMessage("pending");

  // A count failure must never keep someone out of the webinar.
  const tap = await db.from("link_clicks").insert({
    path: "zoom", outcome: "live", event_id: seat.event_id,
    session_date: seat.session_date, registrant_id: seat.seat_id,
  }).abortSignal(AbortSignal.timeout(1200));
  if (tap.error) console.error("[live] join count unavailable");
  return new Response(null, { status: 302, headers: { ...privateHeaders, Location: seat.destination } });
}
