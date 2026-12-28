import { AILG_LIVE, CHALLENGE, KAI_LIVE, liveEventsEnabled, liveJoinUrl, liveOff, liveSession, signupEvent } from "@/lib/live-events";
import { roomEvent } from "@/lib/events";
import { bearerOk } from "@/lib/purchases";
import { db } from "@/lib/db";
import { TOKEN_RE } from "@/lib/registrants";

export const dynamic = "force-dynamic";
const SECRET = process.env.REGISTER_SECRET ?? "";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/registrants/status?token= or ?rid=<site registration id> (Bearer REGISTER_SECRET): what the free
 * training needs to know about one registrant: who they are, their token, and whether they attended (any live
 * attendance row) and for how long. The rid form lets the thank-you page open the course without a token in its URL.
 */
export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), SECRET)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(request.url).searchParams;
  const token = q.get("token") ?? "";
  const rid = q.get("rid") ?? "";
  if (!TOKEN_RE.test(token) && !UUID.test(rid)) return Response.json({ error: "Not found" }, { status: 404 });
  const base = () => db().from("registrants").select("id, token, site_registration_id, session_date, first_name, email, phone, flags, event:events!inner(slug)");
  let reg = TOKEN_RE.test(token)
    ? await base().eq("token", token).maybeSingle()
    : await base().eq("site_registration_id", rid.toLowerCase()).order("created_at", { ascending: false }).limit(1).maybeSingle();
  // A repeat opt-in can have a new site ID but still owns the original live seat.
  if (!reg.error && !reg.data && !TOKEN_RE.test(token) && liveEventsEnabled()) {
    const alias = await db().from("live_registration_aliases").select("registrant_id").eq("site_registration_id", rid.toLowerCase()).maybeSingle();
    if (alias.data) {
      const seat = base().eq("id", alias.data.registrant_id);
      const allowed = [AILG_LIVE, KAI_LIVE, CHALLENGE].filter(slug => signupEvent(slug));
      reg = await (allowed.length > 1 ? seat.in("event.slug", allowed) : seat.eq("event.slug", AILG_LIVE)).maybeSingle();
      if (reg.data) reg.data.site_registration_id = rid.toLowerCase();
    }
  }
  if (reg.error || !reg.data) return Response.json({ error: "Not found" }, { status: 404 });
  const event = reg.data.event as unknown as { slug: string };
  let extra = {};
  const slug = signupEvent(event.slug);
  if (!slug && !roomEvent(event)) return Response.json({ error: "Not found" }, { status: 404 });
  if (slug) {
    if (!liveEventsEnabled()) return liveOff();
    const session = await liveSession(db(), { event: slug, date: reg.data.session_date }).catch(() => null);
    if (!session) return Response.json({ error: "Not found" }, { status: 404 });
    const { title, short_name, session_start_iso } = session.details;
    extra = { ...(slug === CHALLENGE ? session.details : {}), event: slug, title, short_name, session_start_iso, join_url: liveJoinUrl(reg.data.token) };
  }
  const att = await db().from("attendance").select("seconds_watched").eq("registrant_id", reg.data.id).eq("kind", "live");
  const seconds = (att.data ?? []).reduce((s, a) => s + ((a.seconds_watched as number) ?? 0), 0);
  return Response.json(
    // email: the site's engagement Zap finds the sheet row by it; pin: the return-visit PIN the site shows once.
    { token: reg.data.token, site_registration_id: reg.data.site_registration_id, session_date: reg.data.session_date, first_name: reg.data.first_name, email: reg.data.email ?? "", pin: (reg.data.phone ?? "").replace(/\D/g, "").slice(-4), attended: (att.data ?? []).length > 0, seconds_watched: seconds, flags: reg.data.flags ?? {}, ...extra },
    { headers: { "cache-control": "no-store" } },
  );
}
