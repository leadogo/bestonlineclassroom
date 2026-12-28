import { after } from "next/server";
import { db } from "@/lib/db";
import { joinLive, joinMessage, linkUnavailable } from "@/lib/live-links";
import { zoomClient } from "@/lib/zoom-registration";

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const stop = linkUnavailable(request, code);
  if (stop) return stop;
  try {
    return await joinLive(db(), code, zoomClient(), after);
  } catch {
    return joinMessage("unavailable");
  }
}
