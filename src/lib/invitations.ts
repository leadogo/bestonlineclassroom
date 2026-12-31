import { randomInt } from "node:crypto";
import { activeCampaignConfigured, writeInvitationFields, type InvitationField } from "./activecampaign.ts";
import { db } from "./db.ts";
import { liveConfig, signupEvent } from "./live-events.ts";
import { emailHash, isUniqueViolation, joinUrl, TOKEN_RE } from "./registrants.ts";
import { invitationsEnabled, recordingSeat, reserveRecordings, type Person, type Recording } from "./silent-registration.ts";

const events = ["ailg-r", "kai-r", "ailg-l", "kai-live", "challenge"] as const;
type Event = typeof events[number];
type Kind = Event | "resume";
export type Target = { kind: Kind; scope: string; expires_at: string; resume_seconds?: number };
export type Invitation = Person & Target & { code: string };
const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const SHORT_CODE = /^[a-zA-Z0-9]{6}$/;
const BASE = "https://www.bestonlineclassroom.com";

// Partition the leading character so even a deleted code retains its signup destination.
export function newCode(kind: Kind) {
  const group = events.indexOf(kind === "resume" ? "ailg-r" : kind);
  const first = [...alphabet].filter((_, i) => i % events.length === group);
  return first[randomInt(first.length)] + Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

export function signupUrl(code: string) {
  const event = events[alphabet.indexOf(code[0]) % events.length];
  const live = signupEvent(event);
  const path = live ? liveConfig[live].signup : event === "kai-r" ? "/katherine" : "/ai-training";
  return "https://thefuturerealestateagent.com" + path;
}

export const invitationUrl = (code: string) => joinUrl(code, BASE);

export async function issueLinks(person: Person, targets: Target[]) {
  const { email, first_name, phone } = person;
  for (let i = 0; i < 4; i++) {
    const { data, error } = await db().rpc("save_invitations", {
      p_links: targets.map(t => ({ ...t, code: newCode(t.kind), email, first_name, phone })),
    });
    if (error && isUniqueViolation(error)) continue;
    if (error || data?.length !== targets.length) break;
    return data as Invitation[];
  }
  throw Error("Could not issue invitation");
}

export function seatTargets(slugs: readonly Recording[], now: Date): Target[] {
  return slugs.map(kind => ({ kind, scope: "", expires_at: new Date(now.getTime() + 365 * 86400000).toISOString() }));
}

export function seatFields(links: Invitation[]): InvitationField[] {
  return links.filter(l => l.kind === "ailg-r" || l.kind === "kai-r")
    .map(l => ({ field: l.kind === "ailg-r" ? "122" : "123", value: invitationUrl(l.code) }));
}

export async function afterSignup(person: Person) {
  const reserved = await reserveRecordings(person);
  if (!reserved.length || !activeCampaignConfigured()) return;
  try {
    const links = await issueLinks(person, seatTargets(reserved, new Date()));
    await writeInvitationFields({ email: person.email }, seatFields(links));
  } catch {
    console.error("[seat-links] link sync pending");
  }
}

export async function resolveInvitation(code: string, ip: string | null) {
  if (!SHORT_CODE.test(code) || process.env.silent_recording_registration_enabled !== "1") return null;
  const { data, error } = await db().rpc("resolve_invitation", {
    p_code: code, p_bucket: emailHash(new Date().toISOString().slice(0, 10) + "/" + (ip ?? "unknown")),
  }).maybeSingle<Invitation>();
  return !error && data && invitationsEnabled(data.email) ? data : null;
}

export async function openInvitation(link: Invitation, activate = recordingSeat) {
  if (link.kind === "ailg-r" || link.kind === "kai-r") {
    const token = await activate(link, link.kind, true);
    if (token && TOKEN_RE.test(token)) return joinUrl(token, BASE);
  }
  return signupUrl(link.code);
}
