import { after } from "next/server";
import { bearerOk } from "@/lib/purchases";
import { db } from "@/lib/db";
import { CHALLENGE, KAI_LIVE, liveEventsEnabled, liveOff, signupEvent } from "@/lib/live-events";
import { liveConsent, registerLive } from "@/lib/live-registration";
import { zoomClient } from "@/lib/zoom-registration";
import { register } from "@/lib/register";
import { joinUrl, parseRegisterBody, replayUrl } from "@/lib/registrants";

export const dynamic = "force-dynamic";

const SECRET = process.env.REGISTER_SECRET ?? "";

/**
 * POST /api/register (Bearer REGISTER_SECRET): an opt-in becomes a registrant with a unique join link
 * (SPEC-registration-webhook.md). Called by the site before Zapier, and by Zapier for future landing pages.
 * Idempotent on event + session date + email: a retry returns the existing token. Never counts a Test Sample.
 */
export async function POST(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), SECRET)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const receivedAt = new Date().toISOString();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof body === "object" && body && "event" in body && signupEvent(String(body.event).trim()) && !liveEventsEnabled()) {
    return liveOff();
  }
  const parsed = parseRegisterBody(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 422 });
  const input = parsed.input;

  if (signupEvent(input.event)) {
    const consent = liveConsent(body);
    if (!consent) return Response.json({ error: "Invalid consent" }, { status: 422 });
    try {
      return await registerLive(db(), input, consent, zoomClient(), receivedAt, after);
    } catch {
      return Response.json({ error: "Could not register" }, { status: 500 });
    }
  }

  if (input.event === KAI_LIVE || input.event === CHALLENGE) return Response.json({ error: "Unknown event" }, { status: 404 });
  const r = await register(input);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
  const { id, token, session } = r;

  return Response.json({
    registrant_id: id,
    token,
    join_url: joinUrl(token),
    replay_url: replayUrl(token, undefined, r.event.slug),
    session_date: session.date,
    session_start_iso: session.start.toISOString(),
    session_end_iso: session.end.toISOString(),
  });
}
