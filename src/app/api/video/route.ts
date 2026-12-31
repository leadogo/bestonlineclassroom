import { AILG_LIVE } from "@/lib/live-events";
import { liveReplay } from "@/lib/live-replay";
import { db } from "@/lib/db";
import { offDays } from "@/lib/off-days";
import { forcedPreview, hasReplay } from "@/lib/recorded-events";
import { roomEvent } from "@/lib/events";
import { registrantByToken } from "@/lib/attendees";
import { getTeamMember } from "@/lib/auth";
import { liveVideoAllowed, roomState, scheduleOf } from "@/lib/daily-schedule";
import { TOKEN_RE } from "@/lib/registrants";

export const dynamic = "force-dynamic";

/**
 * GET ?token=: the recording's URL for a valid registrant, fetched by the player after the page has loaded so the
 * address never sits in the page source (William, 2026-09-20). Replay tokens past their window get nothing.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const token = q.get("token") ?? "";
  if (!TOKEN_RE.test(token)) return Response.json({ error: "Bad token" }, { status: 400 });
  const r = await registrantByToken(token).catch(() => null);
  if (r?.event.slug === AILG_LIVE) {
    if (r.blocked_at || q.get("kind") !== "replay") return Response.json({ error: "Unavailable" }, { status: 403 });
    const replay = await liveReplay(db(), r);
    if (replay?.state === "expired") return Response.json({ error: "Expired" }, { status: 410 });
    if (replay?.state !== "open") return Response.json({ error: "Unavailable" }, { status: 403 });
    return Response.json({ url: replay.url }, { headers: { "cache-control": "private, no-store" } });
  }
  if (!r || !roomEvent(r.event) || !r.event.video_url) return Response.json({ error: "Not found" }, { status: 404 });
  const daysOff = await offDays();
  if (!liveVideoAllowed(new Date(), q.get("kind"), daysOff)) return Response.json({ error: "Unavailable" }, { status: 403 });
  if (!hasReplay(r.event.slug)) {
    if (q.get("kind") === "replay") return Response.json({ error: "Expired" }, { status: 410 });
    // Omitting kind must not turn the live endpoint into an on-demand replay.
    const at = q.get("at") ?? "";
    const preview = at && forcedPreview(at, request.headers.get("x-preview-key") ?? "", Boolean(await getTeamMember().catch(() => null)));
    if (r.blocked_at || (!preview && roomState(scheduleOf(r.event, daysOff), new Date(), r.session_date).state !== "live")) {
      return Response.json({ error: "Unavailable" }, { status: 403 });
    }
  }
  if (q.get("kind") === "replay" && r.replay_opened_at && r.event.replay_hours > 0) {
    const expiresAt = new Date(r.replay_opened_at).getTime() + r.event.replay_hours * 3_600_000;
    if (Date.now() >= expiresAt) return Response.json({ error: "Expired" }, { status: 410 });
  }
  return Response.json({ url: r.event.video_url }, { headers: { "cache-control": "private, no-store" } });
}
