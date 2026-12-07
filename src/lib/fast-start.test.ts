import { test } from "node:test";
import assert from "node:assert/strict";
import { EMAIL_LOGO_URL, accessToken, recordingState, fastStartItems, fastStartOn, fastStartRecording, fastStartUrl, fastStartWelcome, recordingAvailableAt, verifyAccessToken, withLogo } from "./fast-start.ts";

const SECRET = "synthetic-fast-start-secret";

test("access token: round-trips; forged, tampered, other-secret and junk tokens fail", () => {
  const t = accessToken("pay_e6aiIvW0YcPDY3", SECRET);
  assert.equal(verifyAccessToken(t, SECRET), "pay_e6aiIvW0YcPDY3");
  assert.equal(verifyAccessToken(t.replace("pay_e6", "pay_e7"), SECRET), null, "another payment id with this signature");
  assert.equal(verifyAccessToken(`${t.slice(0, -1)}${t.endsWith("A") ? "B" : "A"}`, SECRET), null, "tampered signature");
  assert.equal(verifyAccessToken(t, "another-secret"), null);
  assert.equal(verifyAccessToken(t, ""), null, "no secret: nothing verifies");
  for (const bad of ["pay_1", ".abc", "pay 1.abc", "x".repeat(400), 42, null, undefined]) assert.equal(verifyAccessToken(bad, SECRET), null, String(bad));
  assert.throws(() => accessToken("pay_1", ""));
  assert.match(fastStartUrl(t), /^https:\/\/thefuturerealestateagent\.com\/fast-start\/open\?t=pay_e6aiIvW0YcPDY3\.[A-Za-z0-9_-]{32}$/);
});

test("welcome email: the page link, the four items, the recording timing", () => {
  const w = fastStartWelcome(" Ana ", "https://thefuturerealestateagent.com/fast-start?t=x");
  assert.ok(w.text.startsWith("Hi Ana,"));
  for (const s of ["https://thefuturerealestateagent.com/fast-start?t=x", "about 3 hours after your session ends", "Script Vault", "AI For Realtors 2027", "Dial Calculator"]) assert.ok(w.text.includes(s), s);
  assert.ok(!/skool/i.test(w.text), "no Skool (William, Dec 7)");
  assert.ok(fastStartWelcome("", "u").text.startsWith("Hi there,"));
  assert.ok(fastStartWelcome("William Kabrall", "u").text.startsWith("Hi William,"), "full name typed as first name");
  assert.ok(withLogo("<p>x</p>").startsWith(`<p style="margin:0 0 20px"><img src="${EMAIL_LOGO_URL}"`) && withLogo("<p>x</p>").endsWith("<p>x</p>"));
  const r = fastStartRecording("Ana", "https://blob.example/ailg-r.mp4", "https://page");
  assert.ok(r.text.includes("https://blob.example/ailg-r.mp4") && r.text.includes("https://page"));
});

test("recording time, items and the switch", () => {
  assert.equal(recordingAvailableAt(new Date("2026-12-08T02:20:00Z")).toISOString(), "2026-12-08T05:20:00.000Z");
  assert.deepEqual(fastStartItems({ FAST_START_PDF_URL: "https://x/p.pdf", FAST_START_AI_TRAINING_URL: "http://insecure", VIP_PLANNER_URL: "" }), { pdf: "https://x/p.pdf", aiTraining: null, calculator: null });
  assert.equal(fastStartOn({ VIP_WELCOME_ON: "1", FAST_START_SECRET: "s" }), true);
  assert.equal(fastStartOn({ VIP_WELCOME_ON: "1" }), false);
  assert.equal(fastStartOn({ FAST_START_SECRET: "s" }), false);
});

test("recording email: waits for session end + 3h, then due; due without a video is flagged, never sent", () => {
  const at = recordingAvailableAt(new Date("2026-12-08T02:20:00Z"));
  assert.equal(recordingState(at, "https://v/x.mp4", new Date("2026-12-08T05:19:59Z")), "waiting");
  assert.equal(recordingState(at, "https://v/x.mp4", new Date("2026-12-08T05:20:00Z")), "due");
  assert.equal(recordingState(at, null, new Date("2026-12-08T06:00:00Z")), "no-video");
  assert.equal(recordingState(null, "https://v/x.mp4", new Date()), "waiting", "no session found: never sends");
});
