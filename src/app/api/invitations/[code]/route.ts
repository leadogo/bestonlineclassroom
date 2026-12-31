import { after } from "next/server";
import { db } from "@/lib/db";
import { signupEvent } from "@/lib/live-events";
import { registerInvitedLive } from "@/lib/live-registration";
import { zoomClient } from "@/lib/zoom-registration";
import { clientIp, ipBlocked } from "@/lib/ip";
import { openInvitation, resolveInvitation, signupUrl } from "@/lib/invitations";
import { isScannerAddress, isScannerAgent } from "@/lib/scanner";

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const h = request.headers;
  const agent = h.get("user-agent");
  const ip = clientIp(h);
  const go = (location: string) => new Response(null, { status: 303, headers: {
    location, "cache-control": "private, no-store", "referrer-policy": "no-referrer",
  } });
  const fallback = signupUrl(code);
  // Next can construct request.url using the internal server hostname.
  const host = h.get("host");
  const protocol = host?.startsWith("127.0.0.1:") || host?.startsWith("localhost:") ? "http" : "https";
  if (!host || h.get("origin") !== protocol + "://" + host || !agent || isScannerAgent(agent) ||
      /bot|crawler|spider|preview|unfurl/i.test(agent) || h.has("next-router-prefetch") ||
      ["purpose", "sec-purpose", "x-purpose"].some(k => /prefetch|preview|prerender/i.test(h.get(k) ?? ""))) return go(fallback);
  try {
    if (await ipBlocked(ip) || (ip && await isScannerAddress(ip, code, agent))) return go(fallback);
    const link = await resolveInvitation(code, ip);
    if (link && signupEvent(link.kind)) {
      return go(await registerInvitedLive(db(), link, zoomClient(), after) ?? fallback);
    }
    return go(link ? await openInvitation(link) : fallback);
  } catch {
    console.error("[seat-links] tap failed");
    return go(fallback);
  }
}
