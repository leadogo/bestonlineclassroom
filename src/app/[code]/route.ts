import { db } from "@/lib/db";
import { joinMessage, linkSeat, linkUnavailable, privateHeaders } from "@/lib/live-links";
import { validZoomUrl } from "@/lib/zoom-registration";

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const stop = linkUnavailable(request, code);
  if (stop) return stop;
  try {
    const seat = await linkSeat(db(), code, true);
    if (!seat) return joinMessage("invalid");
    if (!(Date.parse(seat.ends_at) > Date.now())) return joinMessage("ended");
    if (!validZoomUrl(seat.destination)) return joinMessage("pending");

    // A count failure must never keep someone out of the webinar.
    const tap = await db().from("link_clicks").insert({
      path: "zoom", outcome: "live", event_id: seat.event_id,
      session_date: seat.session_date, registrant_id: seat.seat_id,
    }).abortSignal(AbortSignal.timeout(1200));
    if (tap.error) console.error("[live] join count unavailable");
    return new Response(null, { status: 302, headers: { ...privateHeaders, Location: seat.destination } });
  } catch {
    return joinMessage("unavailable");
  }
}
