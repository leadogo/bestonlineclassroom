import { after } from "next/server";
import { db } from "@/lib/db";
import { liveEventsEnabled } from "@/lib/live-events";
import { joinMessage, joinOrigin, onJoinHost, privateHeaders } from "@/lib/live-links";
import { recoverLink } from "@/lib/live-recovery";
import { sendEmail } from "@/lib/postmark";

export async function POST(request: Request) {
  const h = request.headers;
  if (!onJoinHost(h) || !liveEventsEnabled() || h.get("origin") !== joinOrigin) {
    return new Response("Not Found", { status: 404, headers: privateHeaders });
  }
  const length = Number(h.get("content-length"));
  if (length > 0 && length <= 1024 && h.get("content-type")?.split(";")[0] === "application/x-www-form-urlencoded") {
    const email = new URLSearchParams(await request.text()).get("email") ?? "";
    const ip = h.get("x-vercel-forwarded-for")?.split(",")[0].trim() || "unknown";
    after(async () => {
      try {
        await recoverLink(db(), email, ip, process.env.REGISTER_SECRET ?? "", sendEmail);
      } catch {
        console.error("[live] recovery unavailable");
      }
    });
  }
  return joinMessage("sent");
}
