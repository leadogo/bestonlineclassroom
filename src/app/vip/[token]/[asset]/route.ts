import { db } from "@/lib/db";
import { privateHeaders } from "@/lib/live-links";
import { vipAsset } from "@/lib/vip-assets";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string; asset: string }> }) {
  const { token, asset } = await params;
  const result = await vipAsset(db(), token, asset).catch(() => null);
  if (!result) return new Response("Link unavailable", { status: 404, headers: privateHeaders });
  if (result.url) return new Response(null, { status: 302, headers: { ...privateHeaders, Location: result.url } });
  return new Response(result.text, { headers: { ...privateHeaders, "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff", "Content-Disposition": 'attachment; filename="challenge-' + asset + '.txt"' } });
}
