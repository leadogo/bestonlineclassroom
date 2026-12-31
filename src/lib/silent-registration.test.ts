import { test } from "node:test";
import assert from "node:assert/strict";
import { reserveRecordings } from "./silent-registration.ts";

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
  await reserveRecordings(person, reserve);
  assert.deepEqual(reserve.mock.calls.map(c => c.arguments), [[person, "ailg-r", false], [person, "kai-r", false]]);
});
