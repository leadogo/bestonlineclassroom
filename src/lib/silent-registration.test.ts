import { test } from "node:test";
import assert from "node:assert/strict";
import { invitationsEnabled, reserveRecordings } from "./silent-registration.ts";
import { resumePosition, newCode, openInvitation, seatFields, signupUrl, SHORT_CODE, type Invitation } from "./invitations.ts";
import { currentOrNextSession, AILG_R } from "./daily-schedule.ts";
import { TOKEN_RE } from "./registrants.ts";

const person = { email: "person@example.invalid", first_name: "Person", phone: "" };

test("silent reservations are opt-in, restricted to the pilot if set, never live or test seats", async t => {
  const reserve = t.mock.fn(async () => null);
  const key = "silent_recording_registration_enabled";
  const pilot = "SILENT_RECORDING_ONLY_EMAIL";
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  delete process.env[key];
  await reserveRecordings(person, reserve);
  process.env[key] = "1";
  process.env[pilot] = "other@example.invalid";
  await reserveRecordings(person, reserve);
  delete process.env[pilot];
  await reserveRecordings({ ...person, email: "a-test-sample@thefuturerealestateagent.com" }, reserve);
  assert.equal(reserve.mock.callCount(), 0);
  process.env[pilot] = person.email.toUpperCase();
  assert.ok(invitationsEnabled("  " + person.email.toUpperCase() + " "));
  await reserveRecordings(person, reserve);
  assert.deepEqual(reserve.mock.calls.map(c => c.arguments), [[person, "ailg-r", false], [person, "kai-r", false]]);
});

test("short links use only the two seat fields and cannot collide with room tokens", async () => {
  const links = (["ailg-r", "kai-r"] as const).map(kind => ({
    ...person, kind, code: newCode(kind), scope: "", expires_at: "2030-01-01",
  }));
  for (const link of links) {
    assert.match(link.code, SHORT_CODE);
    assert.doesNotMatch(link.code, TOKEN_RE);
    assert.equal(await openInvitation(link, async (_, slug, activate) => {
      assert.equal(slug, link.kind);
      assert.equal(activate, true);
      return "abcdefghjkmn";
    }), "https://www.bestonlineclassroom.com/j/abcdefghjkmn");
  }
  assert.deepEqual(seatFields(links), links.map((l, i) => ({
    field: String(122 + i), value: "https://www.bestonlineclassroom.com/j/" + l.code,
  })));
});

test("unknown or expired codes retain the right signup page even after deletion", () => {
  for (const [kind, page] of Object.entries({
    "ailg-r": "ai-training", "kai-r": "katherine", "ailg-l": "live-training",
    "kai-live": "katherine", challenge: "challenge", resume: "ai-training",
  })) assert.equal(signupUrl(newCode(kind as Invitation["kind"])), "https://thefuturerealestateagent.com/" + page);
});

test("a seat tap at 7 Eastern stays tonight through the video, then skips blackouts and follows DST", () => {
  for (const [day, start, next] of [
    ["2027-03-13", "2027-03-14T00:00Z", "2027-03-14T23:00Z"],
    ["2027-11-06", "2027-11-06T23:00Z", "2027-11-08T00:00Z"],
  ]) {
    for (const seconds of [5919, 8386]) {
      const at = (ms: number, offDays: string[] = []) =>
        currentOrNextSession({ ...AILG_R, seconds, offDays }, new Date(Date.parse(start) + ms));
      for (const ms of [-1, 0, 1, seconds * 1000 - 1]) assert.equal(at(ms).date, day);
      assert.equal(at(seconds * 1000).start.getTime(), Date.parse(next));
      assert.equal(at(0, [day]).start.getTime(), Date.parse(next));
    }
  }
});

test("replay starts on the last tracked minute with no placeholder for unknown offsets", () => {
  assert.equal(resumePosition(1379, 8386), 1320);
  for (const x of [null, "", 0, -1, 33, 8386, "NaN", Infinity]) assert.equal(resumePosition(x, 8386), 0);
});

test("malformed codes always use the fixed signup page", () => {
  for (const code of ["", "b00000", "b123456789!", "https://example.invalid/"]) {
    assert.equal(signupUrl(code), "https://thefuturerealestateagent.com/ai-training");
  }
});
