// A production Next server, with only loopback credentials and simulated senders.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const person = { email: "lead@example.invalid", first_name: "Sam" };
const token = "abcdefghjkmn";
const reservations = [], activations = [], writes = [], unexpected = [];
const links = new Map();
let audienceTags = [];
let resolves = 0;
const confirmations = [];
let registered = false;
const fixture = http.createServer(async (req, res) => {
  const { pathname, searchParams: q } = new URL(req.url, "http://localhost");
  const table = pathname.split("/").at(-1);
  let body = "";
  for await (const chunk of req) body += chunk;
  const args = JSON.parse(body || "{}");
  res.setHeader("Content-Type", "application/json");
  const send = value => res.end(JSON.stringify(value));
  switch (table) {
    case "events": {
      const slug = q.get("slug").slice(3);
      return send([{ id: slug, slug, timezone: "America/New_York", start_time: "19:00", video_seconds: 8386 }]);
    }
    case "blocked_ips": case "link_clicks": case "ailgr_off_days": case "sms_opt_outs": case "attendance":
      return send([]);
    case "registrants":
      if (q.has("email")) return send([{ id: "existing", token }]);
      assert.equal(q.get("silent"), "eq.false");
      if (q.get("session_date") === "eq.2026-12-31" && q.get("offset") === "0") {
        assert.equal(q.get("source"), "neq.test");
        assert.ok(q.get("select").split(",").includes("moved_in_at"));
        return send([
          { id: "moved", token, created_at: "2026-10-21T19:00:00Z", moved_in_at: "2026-12-31T23:30:00Z" },
          { id: "fresh", token, created_at: "2026-12-31T19:00:00Z", moved_in_at: null },
          { id: "missing", token, created_at: "2026-12-31T19:00:00Z" },
        ]);
      }
      return send([]);
    case "register_live": case "kai_register_live": case "challenge_register_live":
      return send([{ seat_id: "real", seat_token: token, ready: true, created: false, seat_date: "2027-01-11",
        starts_at: "2027-01-12T00:00Z", ends_at: "2027-01-12T02:00Z",
        day2_start: "2027-01-13T00:00Z", day2_end: "2027-01-13T02:00Z" }]);
    case "recording_seat":
      if (!args.p_token) {
        reservations.push(args.p_slug);
        return send(null);
      }
      activations.push(args.p_slug);
      return send(token);
    case "save_invitations":
      for (const row of args.p_links) links.set(row.code, row);
      return send(args.p_links);
    case "resolve_invitation":
      resolves++;
      assert.match(args.p_bucket, /^[a-f0-9]{64}$/);
      return send({ invitation: links.get(args.p_code) });
    case "register_invited_live": {
      assert.deepEqual(Object.keys(args).sort(), ["p_code", "p_hash", "p_tokens"]);
      const created = !registered;
      registered = true;
      return send([{ seat_id: "seat", seat_token: token, ready: true, created }]);
    }
    case "claim_invitation_confirmation":
      assert.equal(args.p_id, "seat");
      return send([{ ...person, seat_id: args.p_id, token, kind: "kai-live",
        session_date: "2027-01-11", starts_at: "2027-01-12T00:00Z" }]);
    case "invitation_confirmations":
      assert.equal(req.method, "DELETE");
      confirmations.push("done");
      return send({});
    case "contacts":
      assert.equal(q.get("email"), person.email);
      return send({ contacts: [{ ...person, id: "1" }] });
    case "contactTags":
      if (req.method === "GET") return send({ contactTags: audienceTags.map(tag => ({ id: "t" + tag, tag })) });
      assert.equal(args.contactTag.contact, "1");
      confirmations.push(args.contactTag.tag);
      return send({ contactTag: { id: "added" } });
    case "1":
      assert.deepEqual(Object.keys(args.contact), ["fieldValues"]);
      writes.push(args.contact.fieldValues);
      return send({ contact: { id: "1" } });
    default:
      unexpected.push(table);
      res.statusCode = 400;
      return send({});
  }
});
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
const port = String(process.env.INVITE_TEST_PORT ?? "3397");
const base = "http://127.0.0.1:" + port;
const url = "http://127.0.0.1:" + fixture.address().port;
const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port], {
  env: { PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1", REGISTER_SECRET: "fixture",
    SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: "fixture", ACTIVECAMPAIGN_API_URL: url,
    ACTIVECAMPAIGN_API_KEY: "fixture", silent_recording_registration_enabled: "1" },
});
const exited = once(child, "exit");
child.stderr.pipe(process.stderr);
try {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("Server exited early");
    if (await fetch(base + "/api/register").catch(() => null)) break;
    await delay(100);
  }
  const headers = { authorization: "Bearer fixture", "user-agent": "Mozilla/5.0 (iPhone)", origin: base };
  const submit = body => fetch(base + "/api/register", { headers, method: "POST", body: JSON.stringify(body) });
  assert.equal((await submit(person)).status, 422);
  assert.equal((await submit({ ...person, event: "ailg-l" })).status, 422);
  for (const event of ["ailg-l", "kai-live", "challenge", "ailg-r", "kai-r"]) {
    const response = await submit({ ...person, event, consent_text: "Fixture", consent_version: "v1", sms_consent: false });
    assert.equal(response.status, 200, event + " " + await response.text() + " " + unexpected);
  }
  for (let i = 0; i < 100 && writes.length < 5; i++) await delay(50);
  assert.equal(writes.length, 5);
  assert.equal(reservations.length, 10);
  for (const fields of writes) assert.deepEqual(fields.map(f => f.field), ["122", "123"]);
  const get = path => fetch(base + path, { headers, redirect: "manual" });
  for (const [path, name] of [["registrants/day", "registrants"], ["metrics/registrations", "registrations"]]) {
    const result = await get("/api/" + path + "?date=2027-01-05");
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json())[name], []);
  }
  const day = await get("/api/registrants/day?event=ailg-r&date=2026-12-31");
  assert.equal(day.status, 200);
  const { registrants } = await day.json();
  assert.deepEqual(registrants.map(r => [r.id, r.moved_in, r.registered_at]), [
    ["moved", true, "2026-10-21T19:00:00Z"],
    ["fresh", false, "2026-12-31T19:00:00Z"],
    ["missing", true, "2026-12-31T19:00:00Z"],
  ]);
  const encore = await (await get("/api/registrants/day?event=kai-r&date=2026-12-31")).json();
  assert.ok(encore.registrants.every(r => !("moved_in" in r)));
  const tap = code => fetch(base + "/api/invitations/" + code, { headers, method: "POST", redirect: "manual" });
  assert.equal((await tap("b00000")).headers.get("location"), "https://thefuturerealestateagent.com/ai-training");
  const unknown = await get("/j/b0000000000");
  assert.equal(unknown.status, 200);
  assert.equal(resolves, 0);
  assert.equal((await tap("b0000000000")).headers.get("location"), "https://thefuturerealestateagent.com/katherine");
  assert.equal(resolves, 1);
  for (const field of writes[0]) {
    const path = new URL(field.value).pathname;
    const code = path.split("/").at(-1);
    const before = resolves;
    const form = await get(path);
    assert.equal(form.status, 200);
    assert.ok((await form.text()).includes("/api/invitations/" + code));
    const post = extra => fetch(base + "/api/invitations/" + code, {
      method: "POST", redirect: "manual", headers: { ...headers, ...extra },
    });
    const count = activations.length;
    await post({ "user-agent": "Slackbot" });
    await post({ purpose: "prefetch" });
    await post({ origin: "https://other.invalid" });
    assert.equal(activations.length, count);
    assert.equal(resolves, before);
    audienceTags = [field.field === "123" ? "506" : "129"];
    assert.match((await post({})).headers.get("location"), /^https:\/\/thefuturerealestateagent.com\//);
    assert.equal(activations.length, count);
    audienceTags = [];
    const tapped = await post({});
    assert.equal(resolves, before + 2); // One each for the suppressed and allowed POST.
    assert.equal(tapped.status, 303);
    assert.equal(tapped.headers.get("location"), "https://www.bestonlineclassroom.com/j/" + token);
  }
  assert.deepEqual(activations, ["ailg-r", "kai-r"]);
  assert.equal(writes.length, 5);
  const liveCode = "d0123456789";
  links.set(liveCode, { ...person, kind: "kai-live", code: liveCode });
  audienceTags = ["506"];
  assert.equal((await tap(liveCode)).headers.get("location"), "https://thefuturerealestateagent.com/katherine");
  assert.equal(registered, false);
  audienceTags = [];
  for (let i = 0; i < 2; i++) {
    assert.equal((await tap(liveCode)).headers.get("location"), "https://join.bookmoreshowings.com/" + token);
  }
  for (let i = 0; i < 100 && confirmations.length < 2; i++) await delay(50);
  assert.deepEqual(confirmations, ["513", "done"]);
  assert.equal(writes.length, 6);
  assert.deepEqual(writes[5].map(f => f.field), ["97", "98", "99", "100", "101", "102", "103", "104"]);
  assert.deepEqual(unexpected, []);
  console.log("Five signup paths, seat fields, counts, fallbacks and browser taps passed.");
} finally {
  child.kill();
  await exited;
  fixture.close();
}
