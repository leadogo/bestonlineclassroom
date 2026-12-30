import { offDays } from "@/lib/off-days";

export async function GET() {
  return Response.json({ dates: await offDays() }, { headers: { "Cache-Control": "no-store" } });
}
