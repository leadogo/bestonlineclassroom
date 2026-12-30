import type { SupabaseClient } from "@supabase/supabase-js";
import { AILG_LIVE, CHALLENGE, KAI_LIVE, type LiveSlug } from "./live-events.ts";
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
  if (!onJoinHost(request.headers) || !TOKEN_RE.test(code)) {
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
  const lookup = (name: string) => db.rpc(name, { p_token: code, p_zoom: zoom }).maybeSingle<Seat>();
  let event: LiveSlug = AILG_LIVE;
  let result = await lookup("live_link");
  if (!result.error && !result.data) {
    event = KAI_LIVE;
    result = await lookup("kai_live_link");
  }
  if (!result.error && !result.data) {
    event = CHALLENGE;
    result = await lookup("challenge_live_link");
  }
  if (result.error) throw new Error("Session unavailable");
  const seat = result.data;
  return seat && { ...seat, event, ended: !(Date.parse(seat.ends_at) > Date.now()) };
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

export function joinMessage(state: "next" | "ended" | "pending" | "invalid" | "sent" | "unavailable", event: LiveSlug = AILG_LIVE) {
  const suffix = event !== AILG_LIVE ? "&event=" + event : "";
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: joinOrigin + "/?state=" + state + suffix } });
}

export async function joinLive(db: SupabaseClient, code: string, zoom: ZoomClient | null) {
  const original = await linkSeat(db, code, true);
  if (!original) return joinMessage("invalid");
  const { event } = original;
  if (event === CHALLENGE && original.ended) return joinMessage("ended", event);

  // Only a human join can move into a later occurrence. Calendar reads never do.
  async function reseat() {
    const rpc = event === KAI_LIVE ? "kai_reseat_live_link" : "reseat_live_link";
    const result = await db.rpc(rpc, { p_token: code, p_new_token: newToken() }).maybeSingle<Seat>();
    if (result.error) throw new Error("Session unavailable");
    return result.data;
  }
  let seat = original.ended ? await reseat() : original;
  if (!seat) return joinMessage("next", event);
  if (!seat.destination) {
    const result = await tryZoom(db, zoom, seat.seat_id, 5000);
    if (result === "empty" && zoom && !original.ended) {
      // Signup's after() callback may hold the lease. Give it one chance to
      // commit, then read the seat again without another Zoom attempt.
      await new Promise(resolve => setTimeout(resolve, 500));
    } else if (result !== "ready") {
      return joinMessage("pending", event);
    }
    // Recheck access and read the committed URL, never the provider response.
    seat = original.ended ? await reseat() : await linkSeat(db, code, true);
    if (!seat) return joinMessage("invalid");
  }
  if (Date.parse(seat.ends_at) <= Date.now()) return joinMessage("ended", event);
  if (!validZoomUrl(seat.destination)) return joinMessage("pending", event);

  // A count failure must never keep someone out of the webinar.
  const tap = await db.from("link_clicks").insert({
    path: "zoom", outcome: "live", event_id: seat.event_id,
    session_date: seat.session_date, registrant_id: seat.seat_id,
  }).abortSignal(AbortSignal.timeout(1200));
  if (tap.error) console.error("[live] join count unavailable");
  return new Response(null, { status: 302, headers: { ...privateHeaders, Location: seat.destination } });
}
