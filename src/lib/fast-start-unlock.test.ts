import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { accessToken, fastStartUrl, verifyAccessToken } from "./fast-start.ts";
import { cleanEmail, pickPurchase, receiptPaymentId, unlock, type Grant, type PurchaseRow, type UnlockDeps } from "./fast-start-unlock.ts";

const SECRET = "synthetic-unlock-secret";
const KIT = "katherine_starter_kit";
const row = (p: Partial<PurchaseRow> & { payment_id: string }): PurchaseRow => ({ product: KIT, status: "succeeded", refunded_at: null, registrant_id: "r1", email: null, created_at: "2026-12-15T00:00:00Z", ...p });

/** An in-memory purchases table + Postmark. `byEmail` matches the row's own email or the registrant's email (r1 = jane). */
function fake(rows: PurchaseRow[], opts: { sendCode?: number; sendOk?: boolean; on?: boolean; registrant?: { id: string; first_name: string | null } | null; grantRace?: PurchaseRow } = {}) {
  const sent: { paymentId: string; to: string; firstName: string }[] = [];
  const grants: Grant[] = [];
  const saved: [string, string][] = [];
  const regEmail: Record<string, string> = { r1: "jane@x.com" };
  const deps: UnlockDeps = {
    secret: SECRET,
    on: opts.on ?? true,
    byPayment: async (id) => rows.find((r) => r.payment_id === id) ?? null,
    byEmail: async (product, email) => rows.filter((r) => r.product === product && (r.email === email || (r.registrant_id && regEmail[r.registrant_id] === email))),
    registrant: async () => opts.registrant ?? null,
    buyer: async (id) => ({ firstName: id === "r1" ? "Jane" : "", event: id === "r1" ? "ailg-r" : null }),
    saveEmail: async (id, email) => { saved.push([id, email]); },
    insertGrant: async (g) => {
      if (opts.grantRace) { rows.push(opts.grantRace); return false; }
      grants.push(g); return true;
    },
    send: async (paymentId, to, firstName) => { sent.push({ paymentId, to, firstName }); return opts.sendOk === false || opts.sendCode ? { ok: false, error: "nope", code: opts.sendCode } : { ok: true }; },
  };
  return { deps, sent, grants, saved };
}
const ask = (email: string, extra: Partial<{ receipt: string }> = {}) => ({ email, product: "fast-start", asked_by: "Abdi", ...extra });

test("resend: same payment, same link as the original welcome, ignores welcome already sent, saves the new address", async () => {
  const f = fake([row({ payment_id: "pay_abc123" })]);
  const out = await unlock(ask("Jane@X.com"), f.deps);
  assert.equal(out.status, "resent");
  assert.equal(out.link, fastStartUrl(accessToken("pay_abc123", SECRET)));
  assert.deepEqual(f.sent, [{ paymentId: "pay_abc123", to: "jane@x.com", firstName: "Jane" }]);
  assert.deepEqual(f.saved, [["pay_abc123", "jane@x.com"]]);
  assert.equal(f.grants.length, 0);
});

test("resend to a corrected address via the receipt: links that purchase, no grant", async () => {
  const f = fake([row({ payment_id: "pay_rZQlnLv3K5KgEQ", registrant_id: null })]);
  const out = await unlock(ask("rosalia@yahoo.com", { receipt: "rZQlnLv3K5KgEQ" }), f.deps);
  assert.equal(out.status, "resent");
  assert.deepEqual(f.saved, [["pay_rZQlnLv3K5KgEQ", "rosalia@yahoo.com"]]);
  assert.equal(f.grants.length, 0);
  assert.equal(f.sent[0].to, "rosalia@yahoo.com");
});

test("an unknown receipt or another product's receipt is not found: nothing sent, nothing granted", async () => {
  for (const r of [row({ payment_id: "pay_other1", product: "bms_client" })]) {
    const f = fake([r]);
    assert.equal((await unlock(ask("a@b.co", { receipt: "pay_nothere1" }), f.deps)).status, "not_found");
    assert.equal((await unlock(ask("a@b.co", { receipt: "other1" }), f.deps)).status, "not_found");
    assert.equal(f.sent.length + f.grants.length, 0);
  }
});

test("no purchase: a free grant row (source grant, amount 0 in the db write) whose link verifies; first name from the registration", async () => {
  const f = fake([], { registrant: { id: "r9", first_name: "Sam" } });
  const out = await unlock(ask("sam@x.com"), f.deps);
  assert.equal(out.status, "granted");
  assert.equal(f.grants.length, 1);
  const g = f.grants[0];
  assert.match(g.payment_id, /^grant_[0-9a-f-]{36}$/);
  assert.equal(g.product, KIT);
  assert.equal(g.email, "sam@x.com");
  assert.equal(g.granted_by, "Abdi");
  assert.equal(g.registrant_id, "r9");
  assert.equal(verifyAccessToken(new URL(out.link!).searchParams.get("t"), SECRET), g.payment_id);
  assert.deepEqual(f.sent, [{ paymentId: g.payment_id, to: "sam@x.com", firstName: "Sam" }]);
});

test("a second unlock for a granted address resends that grant; a race on the grant resends the winner's", async () => {
  const existing = row({ payment_id: "grant_1", email: "sam@x.com", registrant_id: null });
  const again = fake([existing]);
  assert.equal((await unlock(ask("sam@x.com"), again.deps)).status, "resent");
  assert.equal(again.grants.length, 0);
  const race = fake([], { grantRace: existing });
  const out = await unlock(ask("sam@x.com"), race.deps);
  assert.equal(out.status, "resent");
  assert.equal(race.sent[0].paymentId, "grant_1");
});

test("refunded: reported, never resent or regranted", async () => {
  const f = fake([row({ payment_id: "pay_ref1", status: "refunded", refunded_at: "2026-12-16T00:00:00Z" })]);
  const out = await unlock(ask("jane@x.com"), f.deps);
  assert.deepEqual([out.status, out.link], ["refunded", null]);
  assert.equal(f.sent.length + f.grants.length + f.saved.length, 0);
});

test("a paid purchase wins over an older refunded one for the same address", () => {
  const paid = row({ payment_id: "pay_new1", created_at: "2026-12-16T00:00:00Z" });
  const refunded = row({ payment_id: "pay_old1", status: "refunded", refunded_at: "x", created_at: "2026-12-17T00:00:00Z" });
  assert.equal(pickPurchase([refunded, paid])?.payment_id, "pay_new1");
  assert.equal(pickPurchase([refunded])?.payment_id, "pay_old1");
  assert.equal(pickPurchase([]), null);
});

test("Postmark 406 → suppressed, other failures → failed; the link comes back either way", async () => {
  const s = await unlock(ask("jane@x.com"), fake([row({ payment_id: "pay_abc123" })], { sendCode: 406 }).deps);
  assert.equal(s.status, "suppressed");
  assert.match(s.reason!, /bounced or marked us as spam/);
  assert.ok(s.link);
  const failed = fake([row({ payment_id: "pay_abc123" })], { sendOk: false });
  const f = await unlock(ask("typo@x.com"), failed.deps);
  assert.deepEqual([f.status, Boolean(f.link)], ["failed", true]);
  assert.deepEqual(failed.saved, [], "a send that failed never moves the buyer's stored address");
});

test("switched off: nothing read, written or sent", async () => {
  const f = fake([row({ payment_id: "pay_abc123" })], { on: false });
  assert.equal((await unlock(ask("jane@x.com"), f.deps)).status, "off");
  assert.equal(f.sent.length + f.grants.length + f.saved.length, 0);
});

test("bad input throws; emails and receipts are cleaned", async () => {
  await assert.rejects(unlock({ ...ask("jane@x.com"), product: "nope" }, fake([]).deps));
  await assert.rejects(unlock(ask("not-an-email"), fake([]).deps));
  assert.equal(cleanEmail(" Jane_Doe@X.com "), "jane_doe@x.com");
  // `*` and `%` are wildcards in PostgREST / SQL: "*@*.com" must never reach a lookup and match another buyer.
  for (const bad of ["", "a@b", "a b@c.com", "<a@b.com>", "*@*.com", "jane*@gmail.com", "a%@b.com", "a@b*.com", 3, null]) assert.equal(cleanEmail(bad), null, String(bad));
  assert.equal(cleanEmail("o'neil+fs@mail.co.uk"), "o'neil+fs@mail.co.uk");
  assert.equal(receiptPaymentId("rZQlnLv3K5KgEQ"), "pay_rZQlnLv3K5KgEQ");
  assert.equal(receiptPaymentId("pay_rZQlnLv3K5KgEQ"), "pay_rZQlnLv3K5KgEQ");
  assert.equal(receiptPaymentId("pay_x'); drop"), null);
});

// A grant is a purchases row with status succeeded, so any reader that counts or emails "buyers" must filter
// source = 'whop'. This fails when a new reader of purchases forgets it. Allowed without the filter: the buyer page
// (a grant must open it), this unlock, the Whop webhook (writes by Whop payment id), the webhook's own welcome claim.
test("every purchases reader outside the allowlist filters source = 'whop'", () => {
  const ALLOW = new Set(["src/app/api/fast-start/access/route.ts", "src/lib/fast-start-unlock.ts", "src/app/api/registrants/purchase/route.ts"]);
  const root = join(import.meta.dirname, "../..");
  const files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(join(root, d))) { const p = `${d}/${n}`; if (statSync(join(root, p)).isDirectory()) walk(p); else if (/\.(ts|tsx|mts)$/.test(n) && !n.includes(".test.")) files.push(p); } };
  walk("src"); walk("scripts");
  const missing: string[] = [];
  for (const f of files) {
    if (ALLOW.has(f)) continue;
    const src = readFileSync(join(root, f), "utf8");
    // Each statement that reads purchases (a select, a count) and isn't a claim/update keyed by one payment id.
    for (const m of src.matchAll(/from\("purchases"\)\.select\([^;]*?;/g)) {
      if (/\.eq\("payment_id"/.test(m[0])) continue; // one known purchase, not a list of buyers
      if (!/\.eq\("source", "whop"\)/.test(m[0])) missing.push(`${f}: ${m[0].slice(0, 80)}`);
    }
  }
  assert.deepEqual(missing, []);
});
