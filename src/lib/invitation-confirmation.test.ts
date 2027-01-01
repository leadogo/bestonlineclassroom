import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";

Object.assign(process.env, {
  ACTIVECAMPAIGN_API_URL: "https://ac.invalid", ACTIVECAMPAIGN_API_KEY: "fixture",
  silent_recording_registration_enabled: "1", NEXT_PUBLIC_APP_URL: "https://classroom.invalid",
});
delete process.env.SILENT_RECORDING_ONLY_EMAIL;
const { deliverInvitationConfirmation } = await import("./invitation-confirmation.ts");

test("one-tap AC confirmations use the saved seat and write the event before the tag", async t => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock += 250);
  const seat = { seat_id: "seat", email: "seat@example.invalid", token: "abcdefghjkmn",
    session_date: "2027-01-11", starts_at: "2027-01-12T00:00:00+00:00", kind: "ailg-l" };
  const calls: string[] = [];
  let tags: string[] = [];
  let fail = false;
  let already = false;
  let fields: Record<string, string> = {};
  const db = createClient("https://db.invalid", "fixture", { global: { fetch: async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("claim_invitation_confirmation")) {
      calls.push("claim");
      return Response.json([seat]);
    }
    assert.equal(url.pathname, "/rest/v1/invitation_confirmations");
    assert.equal(url.searchParams.get("seat_id"), "eq.seat");
    assert.equal(init?.method, "DELETE");
    calls.push("done");
    return new Response(null, { status: 204 });
  } } });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.host, "ac.invalid");
    const body = JSON.parse(String(init?.body ?? "{}"));
    switch (url.pathname) {
      case "/api/3/contacts":
        assert.equal(url.searchParams.get("email"), seat.email);
        return Response.json({ contacts: [{ email: seat.email, id: "5" }] });
      case "/api/3/contacts/5/contactTags":
        return Response.json({ contactTags: tags.map(tag => ({ tag, id: "a" + tag })) });
      case "/api/3/contacts/5":
        assert.equal(init?.method, "PUT");
        assert.deepEqual(Object.keys(body.contact), ["fieldValues"]);
        calls.push("fields");
        fields = Object.fromEntries(body.contact.fieldValues.map((f: { field: string; value: string }) => [f.field, f.value]));
        return fail ? Response.json({}, { status: 422 }) : Response.json({ contact: { id: "5" } });
      case "/api/3/contactTags":
        assert.equal(init?.method, "POST");
        assert.equal(body.contactTag.contact, "5");
        calls.push(body.contactTag.tag);
        return already ? Response.json({}, { status: 422 }) : Response.json({ contactTag: { id: "9" } });
      default: throw Error("Unexpected request");
    }
  });
  for (const [kind, first, tag, booking] of [
    ["ailg-l", 87, "494", "https://join.bookmoreshowings.com/book/ailg-live"],
    ["kai-live", 97, "513", "https://thefuturerealestateagent.com/katherine/checkout"],
    ["challenge", 105, "514", "https://join.bookmoreshowings.com/book/challenge"],
  ] as const) {
    seat.kind = kind;
    calls.length = 0;
    await deliverInvitationConfirmation(db, "seat");
    assert.deepEqual(calls, ["claim", "fields", tag, "done"]);
    const values = ["2027-01-11", "7:00 PM ET", "https://join.bookmoreshowings.com/abcdefghjkmn",
      "https://join.bookmoreshowings.com/calendar/abcdefghjkmn",
      kind === "ailg-l" ? "https://classroom.invalid/replay/abcdefghjkmn" : "",
      booking, "Monday, January 11", "2027-01-12T00:00:00Z"];
    assert.deepEqual(fields, Object.fromEntries(values.map((v, i) => [first + i, v])));
  }
  calls.length = 0;
  fail = true;
  await assert.rejects(deliverInvitationConfirmation(db, "seat"), /fields unavailable/);
  assert.deepEqual(calls, ["claim", "fields"]);
  fail = false;
  already = true;
  await assert.rejects(deliverInvitationConfirmation(db, null), /tag unavailable/);
  assert.ok(!calls.includes("done"));
  tags = ["514"];
  await deliverInvitationConfirmation(db, null);
  assert.equal(calls.at(-1), "done");
  calls.length = 0;
  process.env.SILENT_RECORDING_ONLY_EMAIL = "different@example.invalid";
  await deliverInvitationConfirmation(db, null);
  assert.deepEqual(calls, ["claim", "done"]);
  delete process.env.SILENT_RECORDING_ONLY_EMAIL;
  for (const tag of ["505", "506", "507", "129", "150"]) {
    seat.kind = "kai-live";
    tags = [tag];
    calls.length = 0;
    await deliverInvitationConfirmation(db, null);
    assert.deepEqual(calls, ["claim", "done"]);
  }
});
