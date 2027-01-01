import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, {
  SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
  ACTIVECAMPAIGN_API_URL: "https://ac.invalid", ACTIVECAMPAIGN_API_KEY: "fixture",
  silent_recording_registration_enabled: "1", next_event_links_enabled: "1", CRON_SECRET: "fixture",
});
delete process.env.SILENT_RECORDING_ONLY_EMAIL;
const { afterSignup, syncResume, openInvitation } = await import("./invitations.ts");
const { sweepInvitations } = await import("./invitation-sweep.ts");
const { GET } = await import("../app/api/cron/next-event-links/route.ts");
const person = { email: "seat@example.invalid", first_name: "Mira", phone: "" };
const now = new Date("2027-01-01T12:30:00Z");

test("the paced AC client sees only seat fields, resume writes and NEXT pairs. Dry runs make no writes", async t => {
  let clock = now.getTime();
  t.mock.method(Date, "now", () => clock += 250);
  const forbidden = {
    email: t.mock.fn(), sms: t.mock.fn(), slack: t.mock.fn(), hyros: t.mock.fn(), pixel: t.mock.fn(),
    capi: t.mock.fn(), zoom: t.mock.fn(), kaitlyn: t.mock.fn(), tags: t.mock.fn(), other: t.mock.fn(),
  };
  const reservations: string[] = [];
  const writes: { field: string; value: string }[][] = [];
  const changes: string[] = [];
  let tags: string[] = [];
  let incomplete = false;
  let missing = false;
  let offset = 1379;
  let issued: import("./invitations.ts").Invitation[] = [];
  let checkpoint = false;
  let conflict = true;
  const sources = new Set<string>();
  const night = (slug: string, day: number, session?: string) => ({
    status: "On", session, event: { slug }, session_date: "2027-01-" + day,
    starts_at: "2027-01-" + (day + 1) + "T00:00Z", ends_at: "2027-01-" + (day + 1) + "T02:00Z",
  });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const query = url.searchParams;
    const path = url.pathname;
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (init?.method && init.method !== "GET") changes.push(path);
    if (url.host === "db.invalid") {
      if (path.endsWith("/events")) return Response.json([{ slug: query.get("slug")?.slice(3), timezone: "America/New_York", start_time: "19:00", video_seconds: 8386 }]);
      if (path.endsWith("/ailgr_off_days")) return Response.json([]);
      if (path.endsWith("/recording_seat")) {
        assert.equal(body.p_token, null);
        assert.equal(body.p_person.email, person.email);
        reservations.push(body.p_slug);
        return Response.json(null);
      }
      if (path.endsWith("/registrant_outcomes")) {
        assert.equal(query.get("left_early"), "eq.true");
        return Response.json([{ registrant_id: "id", session_date: "2027-01-01", live_max_offset: offset, video_seconds: 8386 }]);
      }
      if (path.endsWith("/registrants")) {
        assert.equal(query.get("silent"), "eq.false");
        assert.equal(query.get("event.slug"), "eq.ailg-r");
        return Response.json([{ token: "abcdefghjkmn" }]);
      }
      if (path.endsWith("/save_invitations")) {
        if (conflict) {
          conflict = false;
          return Response.json({ code: "23505" }, { status: 409 });
        }
        issued = body.p_links;
        return Response.json(issued);
      }
      if (path.endsWith("/invitation_sweep")) {
        if (init?.method === "POST") checkpoint = body.complete;
        return Response.json([]);
      }
      if (path.endsWith("/live_sessions")) {
        assert.equal(query.get("status"), "in.(On)");
        return Response.json([night("challenge", 11, "d1"), night("challenge", 12, "d2"),
          night("ailg-l", 12), night("kai-live", 13), night("ailg-l", 19)]);
      }
    }
    if (url.host === "ac.invalid") {
      if (path.endsWith("/tags") && init?.method !== "POST") {
        return Response.json({ tags: [{ tag: "src:challenge", id: "777" }, { tag: "kail_registered", id: "513" }, { tag: "src:kai-r", id: "778" }, { tag: "unrelated", id: "999" }] });
      }
      const contactTags = tags.map(tag => ({ tag, contact: "5", id: "t" + tag }));
      if (path.endsWith("/contactTags") && !init?.method) return Response.json({ contactTags });
      if (path.endsWith("/contacts")) {
        if (query.has("email")) return Response.json({ contacts: missing ? [] : [{ ...person, id: "5" }] });
        assert.equal(query.get("include"), "fieldValues,contactTags");
        if (query.has("listid")) assert.equal(query.get("status"), "1");
        sources.add(query.get("tagid") ?? query.get("listid")!);
        return Response.json({ contactTags: incomplete ? [] : contactTags, contacts: [{ ...person, id: "5", contactTags: contactTags.map(t => t.id) }, { email: "a-test-sample@thefuturerealestateagent.com", id: "8" }] });
      }
      if (path.endsWith("/contacts/5")) {
        assert.deepEqual(Object.keys(body.contact).sort(), ["fieldValues"]);
        writes.push(body.contact.fieldValues);
        return Response.json({ contact: { id: "5" } });
      }
    }
    const key = Object.keys(forbidden).find(k => url.href.toLowerCase().includes(k)) as keyof typeof forbidden;
    (forbidden[key] ?? forbidden.other)();
    throw Error("Unexpected request");
  });

  await afterSignup(person);
  assert.deepEqual(reservations.sort(), ["ailg-r", "kai-r"]);
  assert.deepEqual(writes[0].map(f => f.field), ["122", "123"]);
  assert.equal(writes.length, 1);
  await syncResume("5", person.email, "Mira", "event");
  assert.equal(writes[1][0].field, "124");
  assert.equal(await openInvitation(issued[0]), "https://www.bestonlineclassroom.com/replay/abcdefghjkmn?resume=1320");
  offset = 0;
  await syncResume("5", person.email, "Mira", "event");
  assert.deepEqual(writes[2], [{ field: "124", value: "" }]);

  changes.length = 0;
  const dry = await sweepInvitations({ apply: false, now, backfill: true });
  assert.deepEqual(dry, { scanned: 1, excluded: 0, katherineExcluded: 0, pending: 1, written: 0, failed: 0, truncated: false });
  assert.ok(["304", "4740", "4743", "4744", "4745", "514", "513", "777"].every(id => sources.has(id)));
  assert.equal(sources.has("999"), false);
  assert.equal(sources.has("778"), false);
  const url = "https://server.invalid/api/cron/next-event-links";
  assert.equal((await GET(new Request(url))).status, 401);
  const headers = { authorization: "Bearer fixture" };
  const cron = await GET(new Request(url + "?dry=1", { headers }));
  assert.equal(cron.status, 200);
  assert.equal((await cron.json()).written, 0);
  assert.equal(changes.length, 0);
  assert.equal((await sweepInvitations({ apply: false, now, budgetMs: 0 })).truncated, true);

  const result = await sweepInvitations({ apply: true, now });
  assert.equal(result.written, 1);
  assert.ok(checkpoint);
  assert.deepEqual(writes[3].map(f => f.field).sort(), ["125", "126", "127", "128", "129", "130"]);
  assert.deepEqual(writes[3].filter(f => Number(f.field) >= 128).map(f => f.value), ["January 12", "January 13", "January 11"]);
  assert.equal(changes.some(p => p.includes("register") || p.includes("recording_seat")), false);
  changes.length = 0;
  for (const tag of ["505", "507", "129", "150"]) {
    tags = [tag, "506"];
    const blocked = await sweepInvitations({ apply: true, backfill: true, now });
    assert.equal(blocked.excluded, 1);
    assert.equal(blocked.pending, 0);
    await afterSignup(person);
    await syncResume("5", person.email, "Mira", "event");
  }
  incomplete = true;
  await assert.rejects(sweepInvitations({ apply: true, backfill: true, now }), /Incomplete contact tags/);
  assert.deepEqual(changes, []);
  incomplete = false;
  tags = ["506"];
  reservations.length = 0;
  const buyer = await sweepInvitations({ apply: true, backfill: true, now });
  assert.equal(buyer.katherineExcluded, 1);
  assert.equal(buyer.written, 1);
  assert.deepEqual(writes[4].map(f => f.field).sort(), ["122", "125", "127", "128", "130"]);
  assert.deepEqual(issued.map(i => i.kind), ["ailg-l", "challenge", "ailg-r"]);
  await afterSignup(person);
  assert.deepEqual(writes[5].map(f => f.field), ["122"]);
  assert.deepEqual(reservations, ["ailg-r", "ailg-r"]);
  missing = true;
  changes.length = 0;
  await afterSignup(person);
  assert.deepEqual(changes, ["/rest/v1/rpc/recording_seat", "/rest/v1/rpc/recording_seat"]);
  assert.equal(writes.length, 6);
  for (const f of writes.flat()) {
    assert.ok(Number(f.field) >= 122 && Number(f.field) <= 130);
    if (f.value && Number(f.field) <= 127) assert.match(f.value, /^https:\/\/www\.bestonlineclassroom\.com\/j\/[a-zA-Z0-9]{11}$/);
  }
  for (const [name, mock] of Object.entries(forbidden)) assert.equal(mock.mock.callCount(), 0, name);
});

test("a tapped recording skips registered and still pushes left-early when resume sync or its clear fails", async t => {
  const { pushOutcomeTags } = await import("./outcome-push.ts");
  let clock = now.getTime() + 3600_000;
  t.mock.method(Date, "now", () => clock += 250);
  t.mock.method(console, "error", () => {});
  const actions: string[] = [];
  let failClear = false;
  const row = { email: person.email, registrant_id: "seat", session_date: "2026-12-31", registered: true, left_early: true };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = JSON.parse(String(init?.body ?? "{}"));
    switch (url.pathname.split("/").at(-1)) {
      case "events": return Response.json([{ id: "r", slug: "ailg-r", timezone: "America/New_York",
        start_time: "19:00", video_seconds: 2700, tags: { registered: "ailgr_registered", left_early: "ailgr_leftearly" } }]);
      case "registrant_outcomes":
        if (url.searchParams.has("left_early")) return Response.json({}, { status: 400 });
        return Response.json(url.searchParams.get("offset") === "0" ? [row] : []);
      case "outcome_tags":
        if (init?.method === "POST") actions.push(body.tag);
        return Response.json([{ registrant_id: "seat", tag: "ailgr_registered" }]);
      case "contacts": return Response.json({ contacts: [{ id: "5" }] });
      case "tags": return Response.json({ tags: [{ id: "55", tag: "ailgr_leftearly" }] });
      case "contactTags":
        if (init?.method !== "POST") return Response.json({ contactTags: [] });
        actions.push(body.contactTag.tag);
        return Response.json({ contactTag: { id: "success" } });
      case "5":
        actions.push(JSON.stringify(body.contact.fieldValues));
        return Response.json({ contact: { id: "5" } }, { status: failClear ? 422 : 200 });
      default: throw Error("Unexpected call");
    }
  });
  for (failClear of [false, true]) {
    actions.length = 0;
    const result = await pushOutcomeTags();
    assert.equal(result.sent, 1);
    assert.deepEqual(actions, [JSON.stringify([{ field: "124", value: "" }]), "55", "ailgr_leftearly"]);
  }
});
