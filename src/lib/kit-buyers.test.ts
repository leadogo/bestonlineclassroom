import { test } from "node:test";
import assert from "node:assert/strict";
import { kitBuyerRows, normalizeAdName, UNATTRIBUTED, type KitPurchase } from "./kit-buyers.ts";
import { bearerOk } from "./purchases.ts";

const KIT = "katherine_starter_kit";
const sale = (utm_content: string | null, purchased_at: string, extra: Partial<KitPurchase> = {}): KitPurchase => ({ product: KIT, status: "succeeded", refunded_at: null, purchased_at, created_at: purchased_at, utm_content, ...extra });

test("normalizeAdName: leadogo's key (after ' · ', Copy/Fixed suffixes stripped until stable)", () => {
  assert.equal(normalizeAdName("Campaign X · SUN2-H03-V3"), "SUN2-H03-V3");
  assert.equal(normalizeAdName("  SUN2-H03-V3  "), "SUN2-H03-V3");
  assert.equal(normalizeAdName("SUN2-H03-V3 - Copy"), "SUN2-H03-V3");
  assert.equal(normalizeAdName("SUN2-H03-V3 - copy 2"), "SUN2-H03-V3");
  assert.equal(normalizeAdName("SUN2-H03-V3 (Fixed)"), "SUN2-H03-V3");
  assert.equal(normalizeAdName("SUN2-H03-V3 - Fixed"), "SUN2-H03-V3");
  assert.equal(normalizeAdName("X · SUN2-H03-V3 (Fixed) - Copy 3 - Copy"), "SUN2-H03-V3");
  assert.equal(normalizeAdName(""), "");
  assert.equal(normalizeAdName(null), "");
  assert.equal(normalizeAdName("   "), "");
});

test("kitBuyerRows: groups by normalized ad, blank goes to UNATTRIBUTED, most buyers first", () => {
  const { total, rows } = kitBuyerRows([
    sale("A · H03", "2026-12-08T10:00:00Z"),
    sale("H03 - Copy", "2026-12-07T09:00:00Z"),
    sale("H03 (Fixed)", "2026-12-09T11:00:00Z"),
    sale("W1-A2", "2026-12-08T12:00:00Z"),
    sale(null, "2026-12-10T00:00:00Z"),
    sale("  ", "2026-12-11T00:00:00Z"),
  ], KIT, null, null);
  assert.equal(total, 6);
  assert.deepEqual(rows, [
    { ad_name: "H03", kit_buyers: 3, first_purchase_at: "2026-12-07T09:00:00.000Z", last_purchase_at: "2026-12-09T11:00:00.000Z" },
    { ad_name: UNATTRIBUTED, kit_buyers: 2, first_purchase_at: "2026-12-10T00:00:00.000Z", last_purchase_at: "2026-12-11T00:00:00.000Z" },
    { ad_name: "W1-A2", kit_buyers: 1, first_purchase_at: "2026-12-08T12:00:00.000Z", last_purchase_at: "2026-12-08T12:00:00.000Z" },
  ]);
});

test("kitBuyerRows: refunded, non-succeeded and other products are not counted", () => {
  const { total, rows } = kitBuyerRows([
    sale("H03", "2026-12-08T10:00:00Z"),
    sale("H03", "2026-12-08T10:00:00Z", { status: "refunded", refunded_at: "2026-12-09T00:00:00Z" }),
    sale("H03", "2026-12-08T10:00:00Z", { refunded_at: "2026-12-09T00:00:00Z" }),
    sale("H03", "2026-12-08T10:00:00Z", { status: "pending" }),
    sale("H03", "2026-12-08T10:00:00Z", { product: "bms_retainer" }),
  ], KIT, null, null);
  assert.equal(total, 1);
  assert.equal(rows[0].kit_buyers, 1);
});

test("kitBuyerRows: since/until are inclusive UTC days on purchased_at (created_at when it is missing)", () => {
  const list = [
    sale("H03", "2026-12-06T23:59:59Z"),
    sale("H03", "2026-12-07T00:00:00Z"),
    sale("H03", "2026-12-08T23:59:59Z"),
    sale("H03", "2026-12-09T00:00:00Z"),
    sale("H03", "", { purchased_at: null, created_at: "2026-12-08T05:00:00Z" }),
  ];
  assert.equal(kitBuyerRows(list, KIT, "2026-12-07", "2026-12-08").total, 3);
  assert.equal(kitBuyerRows(list, KIT, "2026-12-09", null).total, 1);
  assert.equal(kitBuyerRows(list, KIT, null, "2026-12-06").total, 1);
  assert.equal(kitBuyerRows(list, KIT, null, "9999-12-31").total, 5, "a far-future until still counts everything");
});

test("kitBuyerRows: rows carry only the ad and counts, never who bought", () => {
  const withPii = { ...sale("H03", "2026-12-08T10:00:00Z"), email: "ana@example.com", payment_id: "pay_1", registrant_id: "r1", amount: 9.97 } as KitPurchase;
  const { rows } = kitBuyerRows([withPii], KIT, null, null);
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ["ad_name", "first_purchase_at", "kit_buyers", "last_purchase_at"]);
});

test("the route's auth: a missing or wrong bearer is refused (401)", () => {
  assert.equal(bearerOk(null, "s3cret"), false);
  assert.equal(bearerOk("Bearer nope", "s3cret"), false);
  assert.equal(bearerOk("s3cret", "s3cret"), false);
  assert.equal(bearerOk("Bearer s3cret", ""), false);
  assert.equal(bearerOk("Bearer s3cret", "s3cret"), true);
});
