import { db } from "@/lib/db";
import { calendarFile, calendarSessions, isProvider } from "@/lib/live-calendar";
import { joinMessage, linkSeat, linkUnavailable, privateHeaders } from "@/lib/live-links";

export async function GET(request: Request, { params }: { params: Promise<{ code: string; provider: string }> }) {
  const { code, provider } = await params;
  const stop = linkUnavailable(request, code);
  if (stop) return stop;
  if (!isProvider(provider)) return new Response("Not Found", { status: 404, headers: privateHeaders });
  try {
    const seat = await linkSeat(db(), code);
    if (!seat) return joinMessage("invalid");
    const sessions = await calendarSessions(db(), seat.event_id);
    if (!sessions.length) return joinMessage("ended");
    const file = calendarFile(sessions, seat.short_name, code);
    // Count the button request. The provider doesn't report whether the person saves the event.
    const tap = await db().from("link_clicks").insert({
      path: "calendar", outcome: "add", src: provider, event_id: seat.event_id,
      session_date: seat.session_date, registrant_id: seat.seat_id,
    }).abortSignal(AbortSignal.timeout(1200));
    if (tap.error) console.error("[live] calendar count unavailable");
    return new Response(file, { headers: {
      ...privateHeaders, "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": (provider === "apple" ? "inline" : "attachment") + '; filename="ai-appointments-live.ics"',
    } });
  } catch {
    return joinMessage("unavailable");
  }
}
