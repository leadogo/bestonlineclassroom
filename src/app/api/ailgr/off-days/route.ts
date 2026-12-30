import { offDays } from "@/lib/off-days";

export async function GET() {
  return Response.json({ dates: await offDays() }, { headers: { "Cache-Control": "public, s-maxage=30" } });
}
