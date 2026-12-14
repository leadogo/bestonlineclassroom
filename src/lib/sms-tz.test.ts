import { test } from "node:test";
import assert from "node:assert/strict";
import { SPLIT_CODES, smsTz, smsTzWriteEnabled, UNKNOWN } from "./sms-tz.ts";

test("smsTz: single-zone area codes map to their zone, any spelling", () => {
  assert.equal(smsTz("+12125550123"), "America/New_York");
  assert.equal(smsTz("(312) 555-0123"), "America/Chicago");
  assert.equal(smsTz("13035550123"), "America/Denver");
  assert.equal(smsTz("602-555-0123"), "America/Phoenix", "Arizona keeps its own zone (no DST)");
  assert.equal(smsTz("+14155550123"), "America/Los_Angeles");
  assert.equal(smsTz("+14165550123"), "America/Toronto");
  assert.equal(smsTz("+16045550123"), "America/Vancouver");
  assert.equal(smsTz("+13065550123"), "America/Regina");
  assert.equal(smsTz("+19075550123"), "America/Anchorage");
  assert.equal(smsTz("+18085550123"), "Pacific/Honolulu");
});

test("smsTz: split, non-geographic, toll-free, foreign and junk numbers fail closed to unknown", () => {
  assert.ok(SPLIT_CODES.length >= 20);
  for (const c of SPLIT_CODES) assert.equal(smsTz(`+1${c}5550123`), UNKNOWN, c);
  for (const p of ["+18675550123", "+16005550123", "+18005550123", "+18885550123", "+15555550123", "+442079460958", "12345", "", null, undefined, "+11235550123"]) assert.equal(smsTz(p), UNKNOWN, String(p));
});

test("smsTzWriteEnabled: OFF unless set to 1 or true", () => {
  assert.equal(smsTzWriteEnabled(undefined), false);
  assert.equal(smsTzWriteEnabled(""), false);
  assert.equal(smsTzWriteEnabled("0"), false);
  assert.equal(smsTzWriteEnabled("1"), true);
  assert.equal(smsTzWriteEnabled("true"), true);
});
