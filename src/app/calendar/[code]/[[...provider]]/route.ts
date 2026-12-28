import { db } from "@/lib/db";
import { CHALLENGE, challengePair, KAI_LIVE } from "@/lib/live-events";
import { calendarFile, challengeCalendar, deviceCalendar, isProvider, nextCalendarSession, nextCalendarUrl } from "@/lib/live-calendar";
import { joinMessage, linkSeat, linkUnavailable, privateHeaders } from "@/lib/live-links";

export async function GET(request: Request, { params }: { params: Promise<{ code: string; provider?: string[] }> }) {
  const { code, provider: parts } = await params;
  const stop = linkUnavailable(request, code);
  if (stop) return stop;
  const provider = parts?.[0] ?? deviceCalendar(request.headers.get("user-agent") ?? "");
  if ((parts && parts.length !== 1) || !isProvider(provider)) return new Response("Not Found", { status: 404, headers: privateHeaders });
  try {
    const seat = await linkSeat(db(), code);
    if (!seat) return joinMessage("invalid");
    const pair = seat.event === CHALLENGE ? await challengePair(db(), seat.session_date) : null;
    if (seat.event === CHALLENGE && (!pair || Date.parse(pair.day2_end) <= Date.now())) return joinMessage("ended", seat.event);
    const session = pair ? seat : await nextCalendarSession(db(), seat);
    if (!session) return joinMessage("next", seat.event);
    // Count the button request. The provider doesn't report whether the person saves the event.
    const tap = await db().from("link_clicks").insert({
      path: "calendar", outcome: "add", src: provider, event_id: seat.event_id,
      session_date: seat.session_date, registrant_id: seat.seat_id,
    }).abortSignal(AbortSignal.timeout(1200));
    if (tap.error) console.error("[live] calendar count unavailable");
    if (!pair && (provider === "google" || provider === "outlook")) {
      const location = nextCalendarUrl(session, seat.short_name, code, provider);
      return new Response(null, { status: 302, headers: { ...privateHeaders, Location: location } });
    }
    const filename = pair ? "challenge.ics" : seat.event === KAI_LIVE ? "katherine-ai-live.ics" : "ai-appointments-live.ics";
    return new Response(pair ? challengeCalendar(pair, code) : calendarFile(session, seat.short_name, code), { headers: {
      ...privateHeaders, "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": (provider === "apple" ? "inline" : "attachment") + '; filename="' + filename + '"',
    } });
  } catch {
    return joinMessage("unavailable");
  }
}
