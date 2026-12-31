import { createHash } from "node:crypto";
import type { Review } from "./attendance-review.ts";
import { challengeSessionDay } from "./challenge-booking.ts";
import { KAI_LIVE, liveConfig } from "./live-events.ts";
import { db, pageAll } from "./db.ts";
import { zoned } from "./tz.ts";

const FIRST = "2027-01-05";
export const reviewedFunnels = ["ailg-l", "kai-live", "challenge"];

type Session = {
  event_id: string; session_date: string; session: string | null;
  starts_at: string; ends_at: string; zoom_starts_at: string | null; zoom_ends_at: string | null;
  event: { slug: string };
};
type Row = Review["rows"][number];
type Release = { by: string; at: string; offer: string | null; manual: boolean };
type Snapshot = { notified_at: string; review: Review & { release?: Release } };
type Admin = { id: string; role: string } | null;

function prefix(s: Session) {
  if (s.event.slug === "ailg-l") return "ailgl";
  if (s.event.slug === KAI_LIVE) return liveConfig[KAI_LIVE].ac.tags;
  if (s.event.slug === "challenge") {
    const day = challengeSessionDay(s.session_date, s.session);
    return day && "chal_" + day;
  }
  return null;
}

// Only bridge a real disconnect followed by a rejoin. No grace for arriving
// after the offer or leaving before it and never returning.
export function atOffer(intervals: Row["intervals"], offer: number) {
  return intervals.some(([start, end], i) => {
    if (start <= offer && offer < end) return true;
    const next = intervals[i + 1]?.[0];
    return end <= offer && offer < next && next - end <= 120_000;
  });
}

export function attendanceTags(funnel: string, date: string, row: Row, offer: string | null) {
  if (row.unresolved) return [];
  // The first dated tag is the single follow-up branch for this session.
  const outcomes = row.no_show ? ["noshow"] : row.left_early ? ["leftearly"] : [];
  if (row.attended) outcomes.push("attended");
  if (funnel === liveConfig[KAI_LIVE].ac.tags && row.attended && !row.left_early) outcomes.push("stayed");
  const names = outcomes.flatMap(o => [funnel + "_" + date + "_" + o, funnel + "_" + o]);
  if (funnel === "ailgl" && offer && atOffer(row.intervals, Date.parse(offer))) names.push("ailgl_stayed_offer");
  return names;
}

export async function sessionReview(s: Session, signal: AbortSignal) {
  const funnel = prefix(s);
  if (!funnel || s.session_date < FIRST) return null;
  const { data, error } = await db().from("live_attendance_reviews").select("review,notified_at")
    .eq("event_id", s.event_id).eq("session_date", s.session_date).abortSignal(signal).maybeSingle<Snapshot>();
  if (error) throw Error("Attendance unavailable");
  if (!data?.notified_at || !data.review?.rows.length) return null;
  const { review, notified_at } = data;
  let offer = review.release?.offer ?? null;
  if (funnel === "ailgl" && !review.release) {
    const press = await db().from("live_control_presses").select("pressed_at")
      .eq("event_id", s.event_id).eq("session_date", s.session_date).eq("action", "booking")
      .order("pressed_at").limit(1).abortSignal(signal).maybeSingle();
    if (press.error) throw Error("Booking history unavailable");
    offer = press.data?.pressed_at ?? null;
  }
  const ready = (s.session_date > FIRST || !!review.release?.by) && (funnel !== "ailgl" || !!offer);
  return { review, notified_at, funnel, offer, ready };
}

export async function adminReview(member: Admin, event: string, date: string) {
  if (member?.role !== "admin" ||
    !reviewedFunnels.includes(event) || !/^\d{4}-\d\d-\d\d$/.test(date)) return null;
  const signal = AbortSignal.timeout(15_000);
  const { data: session, error } = await db().from("live_sessions")
    .select("event_id,session_date,session,starts_at,ends_at,zoom_starts_at,zoom_ends_at,event:events!inner(slug)")
    .eq("event.slug", event).eq("event.join_mode", "zoom").neq("status", "Vacation").eq("session_date", date)
    .abortSignal(signal).maybeSingle<Session>();
  if (error || !session) return null;
  const snapshot = await sessionReview(session, signal);
  if (!snapshot) return null;
  const seats = await pageAll<{ id: string; email: string | null }>((from, to) => db().from("registrants")
    .select("id,email").eq("event_id", session.event_id).eq("session_date", date).neq("source", "test")
    .is("blocked_at", null).order("id").range(from, to).abortSignal(signal));
  const emails = new Map(seats.map(s => [s.id, s.email]));
  const { rows, counts } = snapshot.review;
  const complete = seats.length === counts.registered && rows.length === counts.registered &&
    rows.every(r => emails.has(r.registrant_id));
  const version = createHash("sha256").update(JSON.stringify([session, snapshot, seats])).digest("hex");
  return { ...snapshot, session, emails, version, complete };
}

export async function releaseAttendance(member: Admin, event: string, date: string, version: string, form: FormData) {
  if (member?.role !== "admin" || process.env.live_outcomes_enabled !== "1" || form.get("matches") !== "yes") return false;
  const current = await adminReview(member, event, date);
  if (!current) return false;
  const { session, review, notified_at } = current;
  if (review.release || current.ready || !current.complete || current.version !== version) return false;
  let offer = current.offer;
  const manual = !offer && current.funnel === "ailgl";
  if (manual) {
    const time = String(form.get("time"));
    if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)) return false;
    const [y, m, d] = date.split("-").map(Number);
    const [hour, minute, second = 0] = time.split(":").map(Number);
    const at = +zoned(y, m, d, hour, minute, "America/New_York") + second * 1000;
    if (at < Date.parse(session.zoom_starts_at ?? session.starts_at) || at > Date.parse(session.zoom_ends_at ?? session.ends_at)) return false;
    offer = new Date(at).toISOString();
  }
  // Only the first confirmation can stamp the reviewed snapshot. The action
  // never contacts AC. The existing paced outcomes cron picks up the release.
  const release = { by: member.id, at: new Date().toISOString(), offer, manual };
  const { data, error } = await db().from("live_attendance_reviews").update({ review: { ...review, release } })
    .eq("event_id", session.event_id).eq("session_date", date).eq("notified_at", notified_at)
    .is("review->release", null).select("event_id");
  return !error && data?.length === 1;
}
