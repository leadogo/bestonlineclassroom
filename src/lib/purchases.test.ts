import { test } from "node:test";
import assert from "node:assert/strict";
import { bearerOk, parsePurchaseReport } from "./purchases.ts";

const RID = "3f6c1a2e-9b7d-4c1e-8a55-2d0f6b9e1c33";

test("bearerOk: exact secret only; an unset secret refuses everything", () => {
  assert.equal(bearerOk("Bearer s3cret", "s3cret"), true);
  assert.equal(bearerOk("Bearer s3cre", "s3cret"), false);
  assert.equal(bearerOk("Bearer s3cretX", "s3cret"), false);
  assert.equal(bearerOk(null, "s3cret"), false);
  assert.equal(bearerOk("Bearer ", ""), false);
});

test("parsePurchaseReport: a kit purchase by the site's registration id; a refund by the payment id", () => {
  assert.deepEqual(parsePurchaseReport({ rid: RID.toUpperCase(), payment_id: "pay_1", status: "succeeded", amount: 9.97, currency: "usd", at: 1765051140, product: "katherine_starter_kit" }), { status: "succeeded", rid: RID, buyer: null, paymentId: "pay_1", product: "katherine_starter_kit", amount: 9.97, currency: "USD", at: new Date(1765051140 * 1000).toISOString() });
  assert.deepEqual(parsePurchaseReport({ payment_id: "pay_1", status: "refunded", at: 1765100000, product: "katherine_starter_kit" }), { status: "refunded", paymentId: "pay_1", product: "katherine_starter_kit", at: new Date(1765100000 * 1000).toISOString() });
});

test("parsePurchaseReport: without a trusted rid, Whop's buyer decides (email, name, session date)", () => {
  const sale = { payment_id: "pay_2", status: "succeeded", amount: 9.97, currency: "USD", at: 1765051140, product: "katherine_starter_kit" };
  const r = parsePurchaseReport({ ...sale, email: " Ana@Example.COM ", first_name: "Ana", session_date: "2026-12-07" });
  assert.equal(r?.status === "succeeded" && r.rid, null);
  assert.deepEqual(r?.status === "succeeded" && r.buyer, { email: "ana@example.com", first_name: "Ana", session_date: "2026-12-07" });
  const noName = parsePurchaseReport({ ...sale, email: "ana@example.com", session_date: "soon" });
  assert.deepEqual(noName?.status === "succeeded" && noName.buyer, { email: "ana@example.com", first_name: "Guest", session_date: null }, "no name = Guest; a junk date = the next session");
  assert.equal(parsePurchaseReport({ ...sale, email: "not an email" }), null, "no rid and no usable email: nothing to tie it to");
  assert.equal(parsePurchaseReport(sale), null);
  const both = parsePurchaseReport({ ...sale, rid: RID, email: "ana@example.com" });
  assert.equal(both?.status === "succeeded" && both.rid, RID, "a trusted rid still wins");
});

test("parsePurchaseReport rejects other products, bad ids and junk", () => {
  const ok = { rid: RID, payment_id: "pay_1", status: "succeeded", amount: 9.97, currency: "USD", at: 1765051140, product: "katherine_starter_kit" };
  assert.equal(parsePurchaseReport({ ...ok, product: "bms_retainer" }), null, "only the kit is stored here");
  assert.equal(parsePurchaseReport({ ...ok, rid: "not-a-uuid" }), null);
  assert.equal(parsePurchaseReport({ ...ok, payment_id: "pay 1; drop" }), null);
  assert.equal(parsePurchaseReport({ ...ok, amount: -1 }), null);
  assert.equal(parsePurchaseReport({ ...ok, currency: "dollars" }), null);
  assert.equal(parsePurchaseReport({ ...ok, status: "failed" }), null);
  assert.equal(parsePurchaseReport([]), null);
  assert.equal(parsePurchaseReport(null), null);
  assert.ok(parsePurchaseReport({ ...ok, at: "yesterday" }), "a bad time falls back to now");
});
