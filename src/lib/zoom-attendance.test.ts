import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test, { beforeEach } from "node:test";

const secret = "fixture-signing-secret";
Object.assign(process.env, { SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture" });
const { POST } = await import("../app/api/webhooks/zoom/route.ts");
const { GET } = await import("../app/api/registrants/live-attendance/route.ts");

const participant = { user_id: "42", participant_uuid: "connection", registrant_id: "z1",
  email: " Jane@Example.invalid ", user_name: "Jane Example", phone_number: "+12025550101",
  join_time: "2027-01-06T00:02:00Z", leave_time: "2027-01-06T00:40:00Z" };
const webinar = { id: 86531146094, uuid: "instance", participant };
const joined = { event: "webinar.participant_joined", event_ts: 1799193720000,
  payload: { account_id: "fixture", object: webinar } };

function signed(data: unknown, offset = 0) {
  const body = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  const timestamp = Math.floor(Date.now() / 1000) + offset;
  const signature = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  return new Request("https://example.invalid/api/webhooks/zoom", { method: "POST", body,
    headers: { "x-zm-request-timestamp": String(timestamp), "x-zm-signature": "v0=" + signature } });
}

function read(event = "ailg-l", date = "2027-01-05", token = "read-fixture") {
  return GET(new Request(`https://example.invalid/api/registrants/live-attendance?event=${event}&date=${date}`,
    { headers: { authorization: "Bearer " + token } }));
}

const writes: Record<string, unknown>[] = [];
beforeEach(() => {
  delete process.env.ZOOM_WEBHOOK_SECRET_TOKEN;
  Object.assign(process.env, { ZOOM_ACCOUNT_ID: "fixture",
    ZOOM_WEBHOOK_SECRET: secret, REGISTER_SECRET: "read-fixture" });
  writes.length = 0;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://db.invalid/rest/v1/rpc/record_live_attendance");
    writes.push(JSON.parse(String(init?.body)));
    return Response.json(1);
  };
});

test("Zoom accepts the deployment token only when the primary signing secret is absent", async () => {
  process.env.ZOOM_WEBHOOK_SECRET_TOKEN = secret;
  process.env.ZOOM_WEBHOOK_SECRET = "different-primary";
  assert.equal((await POST(signed(joined))).status, 401);
  process.env.ZOOM_WEBHOOK_SECRET = "";
  assert.equal((await POST(signed(joined))).status, 503);
  assert.equal(writes.length, 0);

  delete process.env.ZOOM_WEBHOOK_SECRET;
  assert.equal((await POST(signed({ event: "endpoint.url_validation", payload: { plainToken: "test" } }))).status, 200);
  assert.equal((await POST(signed(joined))).status, 204);
  assert.equal(writes.length, 1);
});

test("both routes fail closed without credentials", async () => {
  delete process.env.ZOOM_WEBHOOK_SECRET;
  delete process.env.REGISTER_SECRET;
  assert.equal((await POST(signed(joined))).status, 503);
  assert.equal((await read()).status, 401);
  assert.equal(writes.length, 0);
});

test("URL challenge requires a fresh signed raw body and never writes", async () => {
  const challenge = { event: "endpoint.url_validation", payload: { plainToken: "test-token" } };
  const response = await POST(signed(challenge));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { plainToken: "test-token",
    encryptedToken: createHmac("sha256", secret).update("test-token").digest("hex") });
  const tampered = signed(challenge);
  tampered.headers.set("x-zm-signature", signed(joined).headers.get("x-zm-signature")!);
  assert.equal((await POST(tampered)).status, 401);
  for (const offset of [-301, 302]) assert.equal((await POST(signed(joined, offset))).status, 401);
  const unsigned = signed(joined);
  unsigned.headers.delete("x-zm-signature");
  assert.equal((await POST(unsigned)).status, 401);
  assert.equal(writes.length, 0);
});

test("reject over 64 KiB before reading a declared oversized body, allow the exact limit", async () => {
  const limit = 64 * 1024;
  const oversized = signed(JSON.stringify(joined).padEnd(limit + 1));
  oversized.headers.set("content-length", String(limit + 1));
  assert.equal((await POST(oversized)).status, 413);
  assert.equal(oversized.bodyUsed, false);
  assert.equal((await POST(signed(" ".repeat(limit + 1)))).status, 413);
  const exact = signed(JSON.stringify(joined).padEnd(limit));
  exact.headers.set("content-length", String(limit));
  assert.equal((await POST(exact)).status, 204);
  assert.equal(writes.length, 1);
});

test("skipped events log only the session window count", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const windows of [0, 1, 2, 3]) {
    globalThis.fetch = async () => Response.json(windows);
    assert.equal((await POST(signed(joined))).status, 204);
  }
  assert.deepEqual(warn.mock.calls.map(call => call.arguments),
    [0, 2, 3].map(matchingWindows => ["[zoom-attendance] skipped event", { matchingWindows }]));
});

test("invalid data, other accounts and unrelated Zoom events never reach the database", async () => {
  assert.equal((await POST(signed("{"))).status, 400);
  assert.equal((await POST(signed({ ...joined, event: "meeting.participant_joined" }))).status, 204);
  assert.equal((await POST(signed({ ...joined, payload: { ...joined.payload, account_id: "elsewhere" } }))).status, 403);
  for (const change of [{ uuid: "" }, { occurrence_id: {} }, { participant: { ...participant, join_time: "bad" } },
    { participant: { ...participant, participant_uuid: "", user_id: "" } }]) {
    assert.equal((await POST(signed({ ...joined, payload: { ...joined.payload, object: { ...webinar, ...change } } }))).status, 400);
  }
  assert.equal(writes.length, 0);
});

test("late delivery preserves Zoom times, connection and retry identity, plus optional occurrence", async () => {
  const leave = { ...joined, event: "webinar.participant_left", event_ts: 1799196000000 };
  for (const event of [leave, joined, joined]) assert.equal((await POST(signed(event))).status, 204);
  const [left, first, retry] = writes;
  assert.deepEqual(first, retry);
  assert.match(String(first.p_key), /^[a-f0-9]{64}$/);
  assert.deepEqual(first, { p_webinar: "86531146094", p_occurrence: null, p_key: left.p_key,
    p_kind: "join", p_when: participant.join_time, p_event_ts: joined.event_ts,
    p_zoom_id: "z1", p_email: "jane@example.invalid" });
  assert.deepEqual(left, { ...first, p_kind: "leave", p_when: participant.leave_time, p_event_ts: leave.event_ts });
  const object = { ...webinar, occurrence_id: "1799193600000",
    participant: { ...participant, participant_uuid: "", registrant_id: "", email: "" } };
  assert.equal((await POST(signed({ ...joined, payload: { ...joined.payload, object } }))).status, 204);
  assert.equal(writes[3].p_occurrence, object.occurrence_id);
  assert.equal(writes[3].p_email, null);
  assert.equal(writes[3].p_zoom_id, null);
  assert.equal("p_name" in writes[3] || "p_phone" in writes[3], false);
  assert.notEqual(writes[3].p_key, first.p_key);
});

test("a database failure requests retry without returning personal details", async () => {
  globalThis.fetch = async () => new Response("fixture failure", { status: 400 });
  const response = await POST(signed(joined));
  assert.equal(response.status, 503);
  assert.equal(await response.text(), "");
  assert.equal((await read()).status, 503);
});

test("Katherine read requires bearer and live date, excludes blocked/unmatched/test, pages by id", async () => {
  assert.equal((await read("ailg-l", "2027-01-05", "wrong")).status, 401);
  assert.equal((await read("ailg-r")).status, 400);
  assert.equal((await read("ailg-l", "2027-02-30")).status, 400);
  const row = { id: 1, registrant_id: "seat", participant_key: "connection", kind: "leave",
    occurred_at: participant.leave_time, event_ts: 1799196000000 };
  const pages: URLSearchParams[] = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/rest/v1/live_attendance_events");
    pages.push(url.searchParams);
    return Response.json(pages.length === 1 ? [row] : []);
  };
  const response = await read();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { event: "ailg-l", date: "2027-01-05", events: [row] });
  assert.equal(pages[1].get("offset"), "1");
  const q = pages[0];
  assert.equal(q.get("order"), "id.asc");
  assert.equal(q.get("session_date"), "eq.2027-01-05");
  assert.equal(q.get("registrants.events.slug"), "eq.ailg-l");
  assert.equal(q.get("registrants.events.join_mode"), "eq.zoom");
  assert.equal(q.get("registrants.source"), "neq.test");
  assert.equal(q.get("registrants.blocked_at"), "is.null");
  assert.match(q.get("select")!, /registrants!inner\(events!inner/);
  assert.doesNotMatch(q.get("select")!, /phone|email|token/);
});
