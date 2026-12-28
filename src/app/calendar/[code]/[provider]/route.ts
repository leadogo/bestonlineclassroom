import { db } from "@/lib/db";
import { calendarFile, calendarSessions, isProvider, nextCalendarUrl } from "@/lib/live-calendar";
import { joinMessage, linkSeat, linkUnavailable, privateHeaders } from "@/lib/live-links";

export async function GET(request: Request, { params }: { params: Promise<{ code: string; provider: string }> }) {
  const { code, provider } = await params;
  const stop = linkUnavailable(request, code);
  if (stop) return stop;
  if (!isProvider(provider)) return new Response("Not Found", { status: 404, headers: privateHeaders });
  try {
    const seat = await linkSeat(db(), code);
    if (!seat) return joinMessage("invalid");
    const sessions = await calendarSessions(db(), seat);
    if (!sessions.length) return joinMessage("ended");
    // Count the button request. The provider doesn't report whether the person saves the event.
    const tap = await db().from("link_clicks").insert({
      path: "calendar", outcome: "add", src: provider, event_id: seat.event_id,
      session_date: seat.session_date, registrant_id: seat.seat_id,
    }).abortSignal(AbortSignal.timeout(1200));
    if (tap.error) console.error("[live] calendar count unavailable");
    if (provider === "google" || provider === "outlook") {
      const location = nextCalendarUrl(sessions[0], seat.short_name, code, provider);
      return new Response(null, { status: 302, headers: { ...privateHeaders, Location: location } });
    }
    return new Response(calendarFile(sessions, seat.short_name, code), { headers: {
      ...privateHeaders, "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": (provider === "apple" ? "inline" : "attachment") + '; filename="ai-appointments-live.ics"',
    } });
  } catch {
    return joinMessage("unavailable");
  }
}
