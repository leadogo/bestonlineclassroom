import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";

Object.assign(process.env, { ACTIVECAMPAIGN_API_URL: "https://ac.invalid", ACTIVECAMPAIGN_API_KEY: "fixture" });
const { applyBooking, callDetails, syncBookings } = await import("./booking-ac.ts");

const start = Date.parse("2027-01-07T17:00Z");
const end = start + 30 * 60_000;
const removeAt = start + 7 * 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const job = {
  email: "jane@example.invalid", call_time: iso(start), call_end: iso(end), event_slug: "demo",
  cancelled: false, phase: "booked" as const, revision: 1, lease_until: iso(start),
};

let clock = start - 3600000;
function fixture(t: import("node:test").TestContext) {
  t.mock.method(Date, "now", () => clock += 250);
  const tags = new Set(["498", "447"]);
  const fields = new Map<string, string>();
  const f = { tags, fields, writes: 0, absent: false, fail: false };
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://ac.invalid");
    const path = url.pathname.slice("/api/3".length);
    if (path === "/contacts") {
      assert.equal(url.searchParams.get("email"), job.email);
      if (f.fail) return Response.json({}, { status: 503 });
      return Response.json({ contacts: f.absent ? [] : [{ id: "9", email: job.email }] });
    }
    if (path === "/contacts/9/contactTags") {
      return Response.json({ contactTags: [...tags].map(tag => ({ tag, id: "assoc-" + tag })) });
    }
    if (path === "/contacts/9/fieldValues") {
      return Response.json({ fieldValues: [...fields].map(([field, value]) => ({ field, value, id: "field-" + field })) });
    }
    f.writes++;
    if (path === "/contactTags/assoc-507") {
      assert.equal(init.method, "DELETE");
      tags.delete("507");
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(String(init.body));
    if (path === "/contactTags") {
      assert.equal(body.contactTag.contact, "9");
      assert.equal(init.method, "POST");
      tags.add(body.contactTag.tag);
      return Response.json(body);
    }
    const { field, value, contact } = body.fieldValue;
    assert.equal(contact, "9");
    assert.equal(path, fields.has(field) ? "/fieldValues/field-" + field : "/fieldValues");
    assert.equal(init.method, fields.has(field) ? "PUT" : "POST");
    fields.set(field, value);
    return Response.json(body);
  });
  return f;
}

test("booked, retry, call end and +7d removal preserve the existing funnel tags", async t => {
  const f = fixture(t);
  assert.deepEqual(await applyBooking(job, start - 1000), { phase: "done", due_at: iso(end) });
  assert.deepEqual([...f.fields], [["95", "2027-01-07T17:00:00Z"], ["96", "demo"]]);
  assert.deepEqual([...f.tags], ["498", "447", "507"]);
  await applyBooking(job, start);
  assert.equal(f.writes, 3);
  assert.deepEqual(await applyBooking({ ...job, phase: "done" }, end), { phase: "remove", due_at: iso(removeAt) });
  assert.deepEqual([...f.tags], ["498", "447", "507", "508"]);
  await applyBooking({ ...job, phase: "done" }, removeAt - 1000);
  assert.equal(f.writes, 4);
  assert.deepEqual(await applyBooking({ ...job, phase: "remove" }, removeAt), { due_at: null });
  assert.deepEqual([...f.tags], ["498", "447", "508"]);
  await applyBooking({ ...job, phase: "remove" }, removeAt);
  assert.equal(f.writes, 5);
});

test("a rebooking updates the call date and source, cancellation removes pending immediately", async t => {
  const f = fixture(t);
  await applyBooking(job, start - 1000);
  const moved = { ...job, event_slug: "other", call_time: iso(start + 86400000), call_end: null };
  assert.deepEqual(await applyBooking(moved, start), { phase: "done", due_at: iso(start + 86400000 + 45 * 60000) });
  assert.deepEqual([...f.fields], [["95", "2027-01-08T17:00:00Z"], ["96", "other"]]);
  for (let i = 0; i < 2; i++) assert.deepEqual(await applyBooking({ ...moved, cancelled: true }, start), { due_at: null });
  assert.deepEqual([...f.tags], ["498", "447"]);
  assert.equal(f.writes, 6);
});

test("a missing contact gets no writes or creation, failed lookups remain retryable", async t => {
  const f = fixture(t);
  f.absent = true;
  assert.deepEqual(await applyBooking(job, start), { due_at: null });
  f.fail = true;
  await assert.rejects(applyBooking(job, start), /lookup failed/);
  assert.equal(f.writes, 0);
  assert.deepEqual(callDetails({}), {});
  assert.deepEqual(callDetails({ call_time: "bad", event_slug: "demo" }), {});
  assert.deepEqual(callDetails({ call_time: iso(start) }), {});
});

test("the worker records the next transition against the claimed revision and lease", async t => {
  fixture(t);
  let claimed = false;
  const writes: unknown[] = [];
  const db = createClient("https://db.invalid", "fixture", { global: { fetch: async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/rpc/claim_booking_ac")) {
      if (claimed) return Response.json([]);
      claimed = true;
      return Response.json([job]);
    }
    writes.push([url.searchParams.get("revision"), url.searchParams.get("lease_until"), JSON.parse(String(init?.body))]);
    return Response.json([{ revision: 1 }]);
  } } });
  await syncBookings(db, 15000);
  assert.deepEqual(writes, [["eq.1", "eq." + job.lease_until, { phase: "done", due_at: iso(end), lease_until: null }]]);
});

test("Leadogo calendar ID and optional funnel label reach CALL_SOURCE unchanged", async t => {
  const f = fixture(t);
  for (const event_slug of ["iclosed-41272", "iclosed-41272 (AILG)", "iclosed-46057 (AILG-R)", "iclosed-81234 (Challenge Day 2)"]) {
    const details = callDetails({ call_time: job.call_time, event_slug });
    assert.equal(details.event_slug, event_slug);
    await applyBooking({ ...job, ...details }, start - 1000);
    assert.equal(f.fields.get("96"), event_slug);
  }
  for (const event_slug of ["other (AILG)", "iclosed-12 (bad\nlabel)", "iclosed-12 (" + "x".repeat(200) + ")"]) {
    assert.deepEqual(callDetails({ call_time: job.call_time, event_slug }), {});
  }
});
