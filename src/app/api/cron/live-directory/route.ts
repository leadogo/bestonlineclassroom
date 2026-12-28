import { db } from "@/lib/db";
import { syncDirectory } from "@/lib/live-directory";
import { bearerOk } from "@/lib/purchases";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.live_directory_enabled !== "1") return Response.json({ skipped: "directory off" });
  const result = await syncDirectory(db());
  return Response.json(result, { status: result.ok ? 200 : 503 });
}
