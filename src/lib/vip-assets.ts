import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fastStartItems, withLogo } from "./fast-start.ts";
import { CHALLENGE_NAME } from "./live-events.ts";
import { toHtml } from "./reminders.ts";
import { escapeMrkdwn } from "./slack.ts";
import { personalZoom } from "./vip-zoom.ts";
import { cma } from "./vip-cma.ts";
import { texts } from "./vip-texts.ts";
import { welcomeCopy } from "./vip-welcome.ts";
import { prompts } from "./vip-prompts.ts";

export type Access = {
  token: string; buyer: string; starts_at: string; seat_date: string; day2: string; event_id: string;
  meeting_id: string; zoom_url: string | null; cents: number;
};

const downloads: Record<string, string> = { prompts, cma, texts };
const welcome = {
  zoom: "Your personal VIP Zoom link", prompts: "Day 2 prompt pack",
  vault: "Katherine Call Script Vault",
  training: "AI For Realtors 2027", calculator: "Dial Calculator",
  cma: "CMA prompt for MLS data", texts: "Follow-up and CRM texts",
};
const guide = { guide: "Katherine AI Fast-Start guide" };
const replays = { day1: "Day 1 workshop recording", day2: "Day 2 recording" };

function https(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const u = new URL(value);
  return u.protocol === "https:" && !u.username && !u.password;
}

function bundle(env: Record<string, string | undefined>) {
  const items = fastStartItems(env);
  return { vault: items.pdf, training: items.aiTraining, calculator: items.calculator };
}

export function guideReady(env: Record<string, string | undefined> = process.env) {
  // A signed buyer link must only go to the FREA guide opener.
  return env.CHALLENGE_GUIDE_URL === "https://thefuturerealestateagent.com/katherine/guide/open";
}

// The buyer's existing random VIP token stays in Classroom. FREA only gets
// a proof scoped to this guide and payment, never a key to the other assets.
function guideProof(id: string, token: string) {
  return createHmac("sha256", token).update("vip-guide-v1:" + id).digest("base64url");
}

export async function activeVipGuide(db: SupabaseClient, id: string, proof: unknown) {
  if (!guideReady() || typeof proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return false;
  const { data, error } = await db.from("challenge_vip").select("token").eq("payment_id", id)
    .is("refunded_at", null).is("needs_refund", null).maybeSingle<{ token: string | null }>();
  if (error) throw Error("VIP access unavailable");
  if (!data?.token) return false;
  return timingSafeEqual(Buffer.from(proof), Buffer.from(guideProof(id, data.token)));
}

export function contentReady(env: Record<string, string | undefined>, copy = { cma, texts, prompts, ...welcomeCopy }) {
  return Object.values(bundle(env)).every(https) && Object.values(copy).every(v => v.trim())
    && ["{{name}}", "{{start}}", "{{links}}"].every(slot => copy.body.split(slot).length === 2);
}

export async function recordings(db: SupabaseClient, row: Access) {
  if (!(Date.now() >= Date.parse(row.starts_at))) return null;
  // Normally Day 2 ends at the 8:30 VIP handoff. Honor any rescheduled end as well.
  const { data, error } = await db.from("live_sessions").select("session_date,recording_url")
    .lte("ends_at", new Date().toISOString())
    .eq("event_id", row.event_id).neq("status", "Vacation").in("session_date", [row.seat_date, row.day2]);
  if (error) throw Error("Replay lookup failed");
  const video = (date: string) => data.find(s => s.session_date === date)?.recording_url;
  const day1 = video(row.seat_date), day2 = video(row.day2);
  return https(day1) && https(day2) ? { day1, day2 } : null;
}

export async function vipAsset(db: SupabaseClient, token: string, key: string) {
  if (!/^[a-f0-9]{64}$/.test(token) || !(Object.hasOwn(welcome,key) || Object.hasOwn(replays,key) || key === "guide")) return null;
  const { data: row, error } = await db.from("challenge_vip")
    .select("payment_id,starts_at,seat_date,day2,event_id,meeting_id,zoom_url").eq("token", token)
    .is("refunded_at", null).is("needs_refund", null).maybeSingle<Access & { payment_id: string }>();
  if (error || !row) return null;
  if (key === "guide") {
    if (!guideReady()) return null;
    const id = row.payment_id;
    return { url: process.env.CHALLENGE_GUIDE_URL + "?t=vip." + id + "." + guideProof(id, token) };
  }
  if (key === "zoom") return personalZoom(row.zoom_url, row.meeting_id) ? { url: row.zoom_url } : null;
  if (Object.hasOwn(downloads, key)) return downloads[key]?.trim() ? { text: downloads[key] } : null;
  const url = key === "day1" || key === "day2" ? (await recordings(db, row))?.[key]
    : (bundle(process.env) as Record<string, unknown>)[key];
  return https(url) ? { url } : null;
}

function privateLinks(token: string, items: Record<string,string>) {
  return Object.entries(items).map(([key, label]) =>
    label + "\nhttps://bestonlineclassroom.com/vip/" + token + "/" + key).join("\n\n");
}

export function vipGuideEmail(token: string) {
  const text = "Your Katherine AI Fast-Start guide is ready. Here’s your personal link.\n\n" + privateLinks(token, guide) + "\n\n-Will";
  return { subject: "Your Katherine AI Fast-Start guide", text, html: withLogo(toHtml(text)),
    trackLinks: false as const, tag: "challenge-guide" };
}

export function vipEmail(row: Access, kind: "welcome" | "recordings", includeGuide = guideReady()) {
  const replay = kind === "recordings";
  const items = replay ? replays : includeGuide ? { ...welcome, ...guide } : welcome;
  const start = new Date(row.starts_at).toLocaleString("en-US", {
    timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const links = privateLinks(row.token, items);
  const name = row.buyer.match(/^[\p{L}'’-]+/u)?.[0] || "there";
  const text = replay
    ? `Hey ${name},\n\nHere are both recordings from your AI Realtor Challenge.\n\nKeep these links for yourself.\n\n${links}\n\n-Will`
    : welcomeCopy.body.replace("{{name}}", name).replace("{{start}}", start).replace("{{links}}", links);
  return { subject: replay ? "Your two AI Realtor Challenge recordings" : welcomeCopy.subject,
    text, html: withLogo(toHtml(text)), trackLinks: false as const, tag: replay ? "challenge-replays" : "challenge-vip" };
}

export function vipHeadline(row: Pick<Access,"buyer"|"cents">, refund: boolean) {
  const name = row.buyer.trim().split(/\s+/)[0]?.replace(/[^\p{L}'’-]/gu, "").slice(0, 40) || "Buyer";
  return (refund ? "Refund · " : "") + `VIP · ${CHALLENGE_NAME} · ` + (row.cents === 0 ? "TEST $0.00" : "$29.97") + " · " + escapeMrkdwn(name);
}
