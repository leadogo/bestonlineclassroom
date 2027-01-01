import type { SupabaseClient } from "@supabase/supabase-js";
import { acApi, attachTag, contactTagIds } from "./activecampaign.ts";
import { invitationContact } from "./invitation-audience.ts";
import { AILG_LIVE, CHALLENGE, KAI_LIVE, liveJoinUrl, signupEvent } from "./live-events.ts";
import { replayUrl, TOKEN_RE } from "./registrants.ts";
import { invitationsEnabled } from "./silent-registration.ts";

// Provisioned AC registration tags and the event fields, in the same order
// as the AILGL, KAIL and CHAL field sets. Never create a tag or subscribe a list.
const mappings = {
  [AILG_LIVE]: { tag: "494", fields: ["87","88","89","90","91","92","93","94"],
    booking: "https://join.bookmoreshowings.com/book/ailg-live" },
  [KAI_LIVE]: { tag: "513", fields: ["97","98","99","100","101","102","103","104"],
    booking: "https://thefuturerealestateagent.com/katherine/checkout" },
  [CHALLENGE]: { tag: "514", fields: ["105","106","107","108","109","110","111","112"],
    booking: "https://join.bookmoreshowings.com/book/challenge" },
} as const;
const timeZone = "America/New_York";
const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "long", day: "numeric" });
type Seat = { seat_id: string; email: string; kind: string; token: string; session_date: string; starts_at: string };

async function confirm(seat: Seat) {
  const event = signupEvent(seat.kind);
  if (!event || !TOKEN_RE.test(seat.token)) throw Error("Invalid live seat");
  const contact = await invitationContact(seat.email);
  if (!contact || contact.audience === "excluded" || (contact.audience === "no-katherine" && event === KAI_LIVE)) return;
  const { fields, tag, booking } = mappings[event];
  const start = new Date(seat.starts_at);
  const values = [
    seat.session_date, time.format(start) + " ET", liveJoinUrl(seat.token),
    "https://join.bookmoreshowings.com/calendar/" + seat.token,
    event === AILG_LIVE ? replayUrl(seat.token, undefined, event) : "",
    booking, day.format(start), start.toISOString().replace(".000Z", "Z"),
  ];
  // Clear any old replay URL when the normal form provides none.
  const fieldValues = fields.map((field, i) => ({ field, value: values[i] }));
  const result = await acApi<{ contact: { id: string } }>("/contacts/" + contact.id, {
    method: "PUT", body: JSON.stringify({ contact: { fieldValues } }),
  });
  if (String(result?.contact?.id) !== contact.id) throw Error("Event fields unavailable");
  // The registration tag starts the automation. Never attach it before the fields land.
  const status = await attachTag(contact.id, tag);
  if (status === "failed" || (status === "already" && !(await contactTagIds(contact.id))?.has(tag))) {
    throw Error("Live registration tag unavailable");
  }
}

// The claim expires on failure. A retry reads eligibility and the session again.
export async function deliverInvitationConfirmation(client: SupabaseClient, id: string | null) {
  const { data, error } = await client.rpc("claim_invitation_confirmation", { p_id: id }).maybeSingle<Seat>();
  if (error) throw Error("Live confirmation unavailable");
  if (!data) return false;
  if (invitationsEnabled(data.email)) await confirm(data);
  const done = await client.from("invitation_confirmations").delete().eq("seat_id", data.seat_id);
  if (done.error) throw Error("Confirmation completion unavailable");
  return true;
}
