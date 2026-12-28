import { db, pageAll } from "../../../../lib/db.ts";
import { bearerOk } from "../../../../lib/purchases.ts";

// MAR-55 reads one session's matched connections. Consent, opt-outs and
// whether a leave is still actionable are checked by Katherine at dial time.
export async function GET(request: Request) {
  if (process.env.zoom_attendance_enabled !== "1") return new Response(null, { status: 404 });
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? ""))
    return new Response(null, { status: 401 });
  const params = new URL(request.url).searchParams;
  const event = params.get("event");
  const date = params.get("date");
  if (!event || !["ailg-l", "kai-live", "challenge"].includes(event) || !date ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) return new Response(null, { status: 400 });

  try {
    const events = await pageAll((from, to) => db().from("live_attendance_events")
      .select("id,registrant_id,participant_key,kind,occurred_at,event_ts,registrants!inner(events!inner())")
      .eq("session_date", date).eq("registrants.session_date", date)
      .eq("registrants.events.slug", event).eq("registrants.events.join_mode", "zoom")
      .neq("registrants.source", "test").is("registrants.blocked_at", null)
      .order("id").range(from, to));
    return Response.json({ event, date, events }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(null, { status: 503 });
  }
}
