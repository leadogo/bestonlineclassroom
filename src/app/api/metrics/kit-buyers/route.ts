import { db, pageAll } from "@/lib/db";
import { kitBuyerRows, type KitPurchase } from "@/lib/kit-buyers";
import { bearerOk, PRODUCTS } from "@/lib/purchases";

export const dynamic = "force-dynamic";

const SECRET = process.env.REGISTER_SECRET ?? "";

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
}

type Row = Omit<KitPurchase, "utm_content"> & { registrant: { attribution: Record<string, unknown> | null } | null };

/** GET /api/metrics/kit-buyers?product=&since=YYYY-MM-DD&until=YYYY-MM-DD (Bearer REGISTER_SECRET): kit buyers per ad (the buyer's own sign-up utm_content) for leadogo (LOG-31). Counts only. */
export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), SECRET)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(request.url).searchParams;
  const product = q.get("product") ?? "katherine_starter_kit";
  if (!PRODUCTS.has(product)) return Response.json({ error: "Unknown product" }, { status: 400 });
  const since = q.get("since");
  const until = q.get("until");
  if ((since && !validDate(since)) || (until && !validDate(until))) return Response.json({ error: "since/until must be YYYY-MM-DD" }, { status: 400 });
  let data: Row[];
  try {
    data = await pageAll<Row>((from, to) =>
      db().from("purchases").select("product, status, refunded_at, purchased_at, created_at, registrant:registrants(attribution)").eq("product", product).eq("status", "succeeded").eq("source", "whop").is("refunded_at", null).order("id").range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
    );
  } catch {
    return Response.json({ error: "Lookup failed" }, { status: 500 });
  }
  const purchases = data.map(({ registrant, ...p }) => ({ ...p, utm_content: typeof registrant?.attribution?.utm_content === "string" ? registrant.attribution.utm_content : null }));
  const { total, rows } = kitBuyerRows(purchases, product, since, until);
  return Response.json({ product, since, until, generated_at: new Date().toISOString(), total, rows }, { headers: { "cache-control": "no-store" } });
}
