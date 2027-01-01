import { acApi, contactTagIds } from "./activecampaign.ts";
import { normalizeEmail } from "./registrants.ts";

// Main's Do not promote rules. A Katherine buyer can still receive AILG and Challenge.
export function invitationAudience(tags: ReadonlySet<string> | ReadonlyMap<string, string>) {
  if (["505", "507", "129", "150"].some(id => tags.has(id))) return "excluded";
  return tags.has("506") ? "no-katherine" : "all";
}

export async function audienceById(id: string) {
  const tags = await contactTagIds(id);
  if (!tags || [...tags.keys()].some(tag => !/^\d+$/.test(tag))) throw Error("Invitation eligibility unavailable");
  return invitationAudience(tags);
}

export async function invitationContact(email: string) {
  const result = await acApi<{ contacts: { id: string; email: string }[] }>("/contacts?email=" + encodeURIComponent(email));
  if (!Array.isArray(result?.contacts) || result.contacts.length > 1) throw Error("Invitation lookup failed");
  const [contact] = result.contacts;
  if (!contact) return null;
  if (!contact.id || normalizeEmail(contact.email) !== normalizeEmail(email)) throw Error("Invitation contact mismatch");
  return { id: contact.id, audience: await audienceById(contact.id) };
}
