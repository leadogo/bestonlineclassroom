import { db } from "../../../../lib/db.ts";
import { runCheckoutChecks } from "../../../../lib/katherine-checkout.ts";
import { bearerOk } from "../../../../lib/purchases.ts";

async function run(request: Request, test: boolean) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) {
    return new Response(null, { status: 401 });
  }
  if (request.method === "HEAD") return new Response(null, { status: 405 });
  try {
    return Response.json({ results: await runCheckoutChecks(db(), test) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Check schedule and Slack delivery" }, { status: 503 });
  }
}

export function GET(request: Request) {
  return run(request, false);
}

// Main's one-off production proof never reserves a real session slot.
export function POST(request: Request) {
  return run(request, true);
}
