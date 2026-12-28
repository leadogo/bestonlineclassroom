import { runAttendanceReview } from "../../../../lib/attendance-review.ts";
import { bearerOk } from "../../../../lib/purchases.ts";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.zoom_attendance_enabled !== "1") return Response.json({ skipped: "attendance off" });
  try {
    return Response.json(await runAttendanceReview());
  } catch {
    return Response.json({ error: "Attendance review unavailable" }, { status: 503 });
  }
}
