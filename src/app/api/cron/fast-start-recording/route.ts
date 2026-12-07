import { sendFastStartRecordings } from "@/lib/fast-start-send";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * The Fast-Start recording email (MAR-5 part B, William Dec 7): every 15 minutes, each unrefunded buyer whose own
 * session ended 3h+ ago gets one email with a direct link to the session's hosted MP4. Off with the welcome
 * (VIP_WELCOME_ON). A due buyer with no video uploaded is listed in `noVideo` and not sent. `?dry=1` lists, sends nothing.
 */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const dry = new URL(request.url).searchParams.get("dry") === "1";
  const result = await sendFastStartRecordings(new Date(), dry);
  if (result.noVideo.length) console.error("[fast-start] recording due but the event has no video", result.noVideo);
  return Response.json({ dry, ...result });
}
