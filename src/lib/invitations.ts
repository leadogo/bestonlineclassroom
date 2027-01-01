import { setTimeout as delay } from "node:timers/promises";
import { randomInt } from "node:crypto";
import { activeCampaignConfigured, writeInvitationFields, type InvitationField } from "./activecampaign.ts";
import { audienceById, invitationContact } from "./invitation-audience.ts";
import { db } from "./db.ts";
import { liveConfig, signupEvent } from "./live-events.ts";
import { invitationBucket } from "./invitation-bucket.ts";
import { isUniqueViolation, joinUrl, replayUrl, TOKEN_RE } from "./registrants.ts";
import { invitationsEnabled, recordings, recordingSeat, reserveRecordings, type Person, type Recording } from "./silent-registration.ts";

const events = ["ailg-r", "kai-r", "ailg-l", "kai-live", "challenge"] as const;
type Event = typeof events[number];
type Kind = Event | "resume";
export type Target = { kind: Kind; scope: string; expires_at: string; resume_seconds?: number };
export type Invitation = Person & Target & { code: string };
const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const SHORT_CODE = /^[a-zA-Z0-9]{11}$/;
const BASE = "https://www.bestonlineclassroom.com";

// Partition the leading character so even a deleted code retains its signup destination.
export function newCode(kind: Kind) {
  const group = events.indexOf(kind === "resume" ? "ailg-r" : kind);
  const first = [...alphabet].filter((_, i) => i % events.length === group);
  return first[randomInt(first.length)] + Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

export const DEFAULT_SIGNUP = "https://thefuturerealestateagent.com/ai-training";
export function signupUrl(code: string) {
  if (!SHORT_CODE.test(code)) return DEFAULT_SIGNUP;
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
  if (!invitationsEnabled(person.email)) return;
  try {
    if (!activeCampaignConfigured()) {
      await reserveRecordings(person);
      return;
    }
    let contact = await invitationContact(person.email);
    // FREA may still be syncing the form. Never provision an AC contact here.
    if (!contact) {
      await delay(2000);
      contact = await invitationContact(person.email);
    }
    if (contact?.audience === "excluded") return;
    const slugs = contact?.audience === "no-katherine" ? ["ailg-r"] as const : recordings;
    const reserved = await reserveRecordings(person, recordingSeat, slugs);
    if (!reserved.length || !contact) return;
    const links = await issueLinks(person, seatTargets(reserved, new Date()));
    await writeInvitationFields({ id: contact.id }, seatFields(links));
  } catch {
    console.error("[seat-links] link sync pending");
  }
}

export async function resolveInvitation(code: string, ip: string | null) {
  if (!SHORT_CODE.test(code) || process.env.silent_recording_registration_enabled !== "1") return null;
  const { data, error } = await db().rpc("resolve_invitation", {
    p_code: code, p_bucket: invitationBucket(ip),
  });
  const result: { invitation?: Invitation; alert?: boolean } | null = data;
  if (result?.alert) console.error("[seat-links] 100 failed invitation lookups in one minute");
  const link = result?.invitation;
  return !error && link && invitationsEnabled(link.email) ? link : null;
}

export function resumePosition(raw: unknown, length: number) {
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) && seconds >= 60 && seconds < length ? Math.floor(seconds / 60) * 60 : 0;
}

// Set the field before the tag that starts the follow-up. Use the most recent
// qualifying session even if the worker is retrying an older tag.
export async function syncResume(cid: string, email: string, first_name: string, eventId: string) {
  if (!invitationsEnabled(email) || await audienceById(cid) === "excluded") return;
  const { data, error } = await db().from("registrant_outcomes")
    .select("registrant_id,session_date,live_max_offset,video_seconds")
    .eq("event_id", eventId).eq("email", email).eq("left_early", true).neq("source", "test")
    .order("session_date", { ascending: false }).limit(1).maybeSingle();
  if (error) throw Error("Resume position unavailable");
  const position = resumePosition(data?.live_max_offset, data?.video_seconds);
  let value = "";
  if (data && position) {
    const [link] = await issueLinks({ email, first_name, phone: "" }, [{
      kind: "resume", scope: data.registrant_id + "/" + data.session_date, resume_seconds: position,
      expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
    }]);
    value = invitationUrl(link.code);
  }
  // Clear a stale value when the current position is unknown.
  await writeInvitationFields({ id: cid }, [{ field: "124", value }]);
}

export async function openInvitation(link: Invitation, activate = recordingSeat) {
  if (link.kind === "ailg-r" || link.kind === "kai-r") {
    const token = await activate(link, link.kind, true);
    if (token && TOKEN_RE.test(token)) return joinUrl(token, BASE);
  }
  if (link.kind === "resume" && link.resume_seconds) {
    const [id, date] = link.scope.split("/");
    const { data } = await db().from("registrants").select("token,event:events!inner(slug)")
      .eq("id", id).eq("email", link.email).eq("session_date", date).eq("silent", false)
      .eq("event.slug", "ailg-r").maybeSingle();
    if (data && TOKEN_RE.test(data.token)) return replayUrl(data.token, BASE) + "?resume=" + link.resume_seconds;
  }
  return signupUrl(link.code);
}
