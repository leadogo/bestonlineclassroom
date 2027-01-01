import { db } from "../../../../lib/db.ts";
import { deliverInvitationConfirmation } from "../../../../lib/invitation-confirmation.ts";
import { sweepInvitations } from "../../../../lib/invitation-sweep.ts";
import { bearerOk } from "../../../../lib/purchases.ts";

export const maxDuration = 300;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  if (request.method !== "GET" || [...params].some(([k, v]) => k !== "dry" || v !== "1")) {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  const dry = params.has("dry");
  if (!dry && (process.env.silent_recording_registration_enabled !== "1" || process.env.next_event_links_enabled !== "1")) {
    return Response.json({ enabled: false });
  }
  try {
    let retryFailed = false;
    if (!dry) {
      try {
        await deliverInvitationConfirmation(db(), null);
      } catch {
        retryFailed = true;
        console.error("[seat-links] live AC retry pending");
      }
    }
    const result = await sweepInvitations({ apply: !dry });
    return Response.json({ dry, ...result }, { status: retryFailed || result.failed ? 503 : 200 });
  } catch {
    return Response.json({ error: "Invitation sweep failed" }, { status: 503 });
  }
}
