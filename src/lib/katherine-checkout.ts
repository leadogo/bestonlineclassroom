import type { SupabaseClient } from "@supabase/supabase-js";
import { KAI_LIVE } from "./live-events.ts";
import { escapeMrkdwn, postNotice, type Notice } from "./slack.ts";

const site = "https://thefuturerealestateagent.com";
const sales = "C06GMSENYRY"; // #sales-reporting, same as FREA katherine-sale.ts
type Slot = "T-60" | "T-5" | "TEST";
type Session = { event_id: string; session_date: string; starts_at: string };

async function checkPage(signal: AbortSignal) {
  const options = { cache: "no-store", redirect: "manual", signal } as const;
  try {
    const buy = await fetch(site + "/katherine/buy", options);
    void buy.body?.cancel();
    const location = buy.headers.get("location");
    if (buy.status !== 307 || !location || !URL.canParse(location)) return "buy redirect missing";
    const target = new URL(location);
    // Do not let a bad Location or a second redirect turn this into an arbitrary fetch.
    if (target.protocol !== "https:" || ![site, "https://whop.com"].includes(target.origin) || target.username || target.password) {
      return "unsafe buy redirect";
    }
    const page = await fetch(target.href, options);
    void page.body?.cancel();
    return page.status === 200 ? null : "checkout returned " + page.status;
  } catch {
    return signal.aborted ? "checkout timed out" : "checkout unreachable";
  }
}

async function checkPlan(signal: AbortSignal) {
  const secret = process.env.REGISTER_SECRET;
  if (!secret) return "plan check not configured";
  try {
    const response = await fetch(site + "/api/live/kai-plan", {
      headers: { authorization: "Bearer " + secret },
      cache: "no-store", redirect: "error", signal,
    });
    if (!response.ok) return "Whop check unavailable";
    return (await response.json())?.onSale === true ? null : "plan not on sale";
  } catch {
    return signal.aborted ? "Whop check timed out" : "Whop check unavailable";
  }
}

export async function checkCheckout() {
  const signal = AbortSignal.timeout(2200);
  const [page, plan] = await Promise.all([checkPage(signal), checkPlan(signal)]);
  return page ?? plan;
}

export function checkoutNotice(slot: Slot, failure: string | null): Notice {
  const label = slot === "TEST" ? "TEST " : "";
  if (!failure) return { kind: "receipt", headline: label + "Katherine checkout OK" + (label ? "" : " (" + slot + ")") };
  return {
    kind: "alert", headline: label + "Katherine checkout FAILED: " + escapeMrkdwn(failure),
    note: "Main: point katherine_buy_target at the backup link.",
  };
}

async function report(db: SupabaseClient, session_key: string, slot: Slot) {
  // Concurrent invocations compete for one insert. Keep the claim on ambiguous
  // delivery (a lost Slack response may still mean the message was posted).
  const key = { session_key, slot };
  const { error } = await db.from("katherine_checkout_checks").insert(key);
  if (error?.code === "23505") return "duplicate";
  if (error) throw error;

  const failure = await checkCheckout();
  const posted = await postNotice(sales, checkoutNotice(slot, failure), { persona: "katherine" });
  const result = await db.from("katherine_checkout_checks")
    .update({ failure, posted_at: posted.ok ? new Date().toISOString() : null }).match(key);
  if (result.error || !posted.ok) throw Error("Check delivery needs review");
  return failure ? "failed" : "ok";
}

export async function runCheckoutChecks(db: SupabaseClient, test: boolean, now = Date.now()) {
  if (test) return [await report(db, "MAR-148", "TEST")];

  // Poll each minute, allowing one extra tick for cron jitter or a missed run.
  const minute = 60_000;
  const { data, error } = await db.from("live_sessions")
    .select("event_id,session_date,starts_at,event:events!inner(slug)")
    .eq("event.slug", KAI_LIVE).eq("status", "On")
    .gt("starts_at", new Date(now + 3 * minute).toISOString())
    .lte("starts_at", new Date(now + 60 * minute).toISOString()).returns<Session[]>();
  if (error || !data) throw Error("Checkout schedule unavailable");
  const due = [];
  for (const session of data) {
    const remaining = Date.parse(session.starts_at) - now;
    for (const offset of [60, 5] as const) {
      const elapsed = offset * minute - remaining;
      if (elapsed >= 0 && elapsed < 2 * minute) {
        due.push(report(db, session.event_id + ":" + session.session_date, `T-${offset}`));
      }
    }
  }
  return Promise.all(due);
}
