import { test } from "node:test";
import assert from "node:assert/strict";

// ensureContact's safety claim (MAR-30): with SMS_TZ_AC_WRITE_ENABLED off, the /contact/sync body is unchanged and no
// /fields call is made. The AC client reads its env at import, so it is imported after the env is set.
process.env.ACTIVECAMPAIGN_API_URL = "https://ac.test";
process.env.ACTIVECAMPAIGN_API_KEY = "k";
const calls: Array<{ path: string; body: unknown }> = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const path = String(url).replace("https://ac.test/api/3", "");
  calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
  const json = path.startsWith("/fields?") ? { fields: [{ id: "99", perstag: "SMS_TZ" }] } : { contact: { id: "c1" } };
  return new Response(JSON.stringify(json), { status: 200 });
}) as typeof fetch;
const { ensureContact } = await import("./activecampaign.ts");

test("ensureContact: switch OFF sends the old body and never looks up the field; ON adds sms_tz", async () => {
  delete process.env.SMS_TZ_AC_WRITE_ENABLED;
  assert.equal(await ensureContact("a@x.com", "Ana", "+12125550123"), "c1");
  assert.deepEqual(calls, [{ path: "/contact/sync", body: { contact: { email: "a@x.com", firstName: "Ana", phone: "+12125550123" } } }]);
  calls.length = 0;
  process.env.SMS_TZ_AC_WRITE_ENABLED = "1";
  await ensureContact("a@x.com", "Ana", "+12125550123");
  assert.deepEqual(calls.map((c) => c.path), ["/fields?limit=100&offset=0", "/contact/sync"]);
  assert.deepEqual(calls[1].body, { contact: { email: "a@x.com", firstName: "Ana", phone: "+12125550123", fieldValues: [{ field: "99", value: "America/New_York" }] } });
  calls.length = 0;
  await ensureContact("b@x.com", "Bo", null);
  assert.deepEqual(calls, [{ path: "/contact/sync", body: { contact: { email: "b@x.com", firstName: "Bo" } } }], "no phone: no sms_tz, even when ON");
  delete process.env.SMS_TZ_AC_WRITE_ENABLED;
});
