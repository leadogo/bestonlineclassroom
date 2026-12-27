import { db } from "@/lib/db";
import { calendarEntry, isProvider } from "@/lib/live-calendar";
import { joinMessage, linkSeat, linkUnavailable, privateHeaders } from "@/lib/live-links";

export async function GET(request: Request, { params }: { params: Promise<{ code: string; provider: string }> }) {
  const { code, provider } = await params;
  const stop = linkUnavailable(request, code);
  if (stop) return stop;
  if (!isProvider(provider)) return new Response("Not Found", { status: 404, headers: privateHeaders });
  try {
    const seat = await linkSeat(db(), code);
    if (!seat) return joinMessage("invalid");
    if (seat.ended) return joinMessage("ended");
    const entry = calendarEntry(seat, code, provider);
    // Count the button request. The provider doesn't report whether the person saves the event.
    const tap = await db().from("link_clicks").insert({
      path: "calendar", outcome: "add", src: provider, event_id: seat.event_id,
      session_date: seat.session_date, registrant_id: seat.seat_id,
    }).abortSignal(AbortSignal.timeout(1200));
    if (tap.error) console.error("[live] calendar count unavailable");
    if (entry.location) return new Response(null, { status: 302, headers: { ...privateHeaders, Location: entry.location } });
    return new Response(entry.file, { headers: {
      ...privateHeaders, "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": (provider === "apple" ? "inline" : "attachment") + '; filename="ai-appointments-live.ics"',
    } });
  } catch {
    return joinMessage("unavailable");
  }
}
