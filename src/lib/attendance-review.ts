import { db, pageAll } from "./db.ts";
import { INTEL_CHANNEL, postNotice, type Notice } from "./slack.ts";
import { zoomReport, type Participant } from "./zoom-report.ts";

type Seat = { id: string; zoom_registrant_id: string | null; email: string | null; source: string; blocked_at: string | null };
type Visit = [number, number];
type Booking = { registrant_id: string | null };

function mergedVisits(visits: Visit[]) {
  const merged: Visit[] = [];
  for (const [start, end] of visits.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

// MAR-72/73 uses the last departure, even after a gap. Offer presence is
// a separate bonus. With no pitch configured, every positive visit qualifies.
function outcome(intervals: Visit[], unresolved: boolean, pitch: number | null) {
  const leave = intervals.at(-1)?.[1];
  const joined = leave !== undefined && !unresolved;
  const early = joined && pitch !== null && leave < pitch;
  return { attended: joined && !early, left_early: early, no_show: !joined && !unresolved };
}

export type PitchSession = {
  event_id: string; session_date: string; kaitlyn_bot_id: string | null; starts_at: string; zoom_starts_at: string | null;
  event: { slug: string; pitch_at_seconds: number | null };
};

export async function firstBooking(s: PitchSession, signal: AbortSignal) {
  let pressed: string | null = null;
  if (s.event.slug === "ailg-l" || s.event.slug === "kai-live") {
    const press = await db().from("live_control_presses").select("pressed_at")
      .eq("event_id", s.event_id).eq("session_date", s.session_date).eq("action", "booking")
      .order("pressed_at").limit(1).abortSignal(signal).maybeSingle<{ pressed_at: string }>();
    if (press.error) throw Error("Booking history unavailable");
    pressed = press.data?.pressed_at ?? null;
  }
  if (!s.kaitlyn_bot_id) return pressed;
  // A Zoom desk link bypasses the booking control. Reservations without an
  // acknowledged post have no timestamp and are not evidence of an offer.
  const post = await db().from("kaitlyn_zoom_posts").select("posted_at")
    .eq("bot_id", s.kaitlyn_bot_id).eq("key", "pitch").not("posted_at", "is", null)
    .order("posted_at").limit(1).abortSignal(signal).maybeSingle<{ posted_at: string }>();
  if (post.error) throw Error("Zoom pitch history unavailable");
  const posted = post.data?.posted_at;
  return posted && (!pressed || Date.parse(posted) < Date.parse(pressed)) ? posted : pressed;
}

export function pitchTime(s: PitchSession, offer: string | null) {
  const offset = s.event.pitch_at_seconds;
  if (!offer && offset == null) return null;
  const pitch = offer ? Date.parse(offer) : Date.parse(s.zoom_starts_at ?? s.starts_at) + Number(offset) * 1000;
  if (!Number.isFinite(pitch)) throw Error("Invalid pitch time");
  return pitch;
}

// Match the 068 webhook rules. Keep conflicting seats out of the no-show
// bucket until reviewed. Never persist Zoom names, email addresses or IDs.
export function attendanceReview(seats: Seat[], participants: Participant[], bookings: Booking[], pitch: number | null = null) {
  const byKey = new Map<string, Seat[]>();
  const eligible = seats.filter(s => s.source !== "test" && !s.blocked_at);
  for (const seat of seats) {
    const email = seat.email?.trim().toLowerCase();
    for (const key of [seat.zoom_registrant_id && "id:" + seat.zoom_registrant_id, email && "email:" + email]) {
      if (key) byKey.set(key, [...(byKey.get(key) ?? []), seat]);
    }
  }
  const unmatched = new Set<string>();
  const conflicts = new Set<string>();
  const visits = new Map<string, Visit[]>();
  for (const [index, row] of participants.entries()) {
    if (row.status === "in_waiting_room") continue;
    const email = row.user_email?.trim().toLowerCase();
    const id = row.registrant_id?.trim();
    const candidates = new Set([
      ...(id && byKey.get("id:" + id) || []),
      ...(email && byKey.get("email:" + email) || []),
    ]);
    const [seat] = candidates;
    if (!seat || candidates.size !== 1 || (email && email !== seat.email?.trim().toLowerCase())) {
      for (const candidate of candidates) conflicts.add(candidate.id);
      unmatched.add(id ? "id:" + id : email ? "email:" + email : "row:" + index);
      continue;
    }
    if (seat.source === "test" || seat.blocked_at) continue;
    const start = Date.parse(row.join_time ?? "");
    const end = Date.parse(row.leave_time ?? "");
    if (!(start <= end)) throw Error("Incomplete Zoom interval");
    if (start === end) continue;
    const list = visits.get(seat.id) ?? [];
    list.push([start, end]);
    visits.set(seat.id, list);
  }
  // Wait for a positive matched interval before assigning any no-shows.
  if (!visits.size) throw Error("No matched visits");
  const rows = eligible.map(({ id }) => {
    const intervals = mergedVisits(visits.get(id) ?? []);
    const seconds = Math.floor(intervals.reduce((sum, [start, end]) => sum + end - start, 0) / 1000);
    const joined = intervals.length > 0;
    const unresolved = !joined && conflicts.has(id);
    return { registrant_id: id, intervals, seconds, unresolved, ...outcome(intervals, unresolved, pitch) };
  });
  const booked = new Set(bookings.map(b => b.registrant_id));
  const counts = {
    registered: rows.length, joined: visits.size, attended: rows.filter(r => r.attended).length,
    leftEarly: rows.filter(r => r.left_early).length, noShow: rows.filter(r => r.no_show).length,
    held: rows.filter(r => r.unresolved).length, unmatched: unmatched.size, booked: rows.filter(r => booked.has(r.registrant_id)).length,
  };
  return { counts, rows, pitch };
}

export type Review = ReturnType<typeof attendanceReview>;
// Manual offer entry can change a provisional result. Rebuild from the
// original intervals so the saved release, admin counts and AC agree.
export function reviewAtPitch<T extends Review>(review: T, pitch: number | null) {
  const rows = review.rows.map(row => ({ ...row, ...outcome(row.intervals, row.unresolved, pitch) }));
  const counts = { ...review.counts, attended: rows.filter(r => r.attended).length,
    leftEarly: rows.filter(r => r.left_early).length, noShow: rows.filter(r => r.no_show).length };
  return { ...review, rows, counts };
}

type Job = {
  event_id: string; session_date: string; slug: string; webinar: string; occurrence: string;
  attempt: number | null; lease: string; review: Review | null; feed_seen: boolean;
};

function notice(job: Job, review: Review | null): Notice {
  const label = job.slug + " " + job.session_date;
  if (!review) return { kind: "alert", headline: label + " Zoom report unavailable after six retries",
    note: "Check Zoom before releasing any tags" };
  const c = review.counts;
  return {
    kind: job.feed_seen ? "read" : "alert",
    headline: label + (job.feed_seen ? " Zoom attendance" : " missing live feed, using Zoom report"),
    numbers: [c.registered + " registered", c.joined + " joined", c.booked + " booked"],
    note: [c.attended + " attended", c.leftEarly + " left early", c.noShow + " no-show", c.held + " held", c.unmatched + " unmatched"].join(" · "),
  };
}

async function collect(job: Job) {
  const signal = AbortSignal.timeout(35_000);
  const participants = await zoomReport(job.webinar, job.occurrence, signal);
  const [seats, bookings, session] = await Promise.all([
    pageAll<Seat>((from, to) => db().from("registrants").select("id,zoom_registrant_id,email,source,blocked_at")
      .eq("event_id", job.event_id).eq("session_date", job.session_date).order("id").range(from, to).abortSignal(signal)),
    pageAll<Booking>((from, to) => db().from("bookings").select("registrant_id")
      .eq("event_id", job.event_id).eq("session_date", job.session_date).eq("status", "scheduled")
      .order("id").range(from, to).abortSignal(signal)),
    db().from("live_sessions").select("event_id,session_date,kaitlyn_bot_id,starts_at,zoom_starts_at,event:events!inner(slug,pitch_at_seconds)")
      .eq("event_id", job.event_id).eq("session_date", job.session_date).abortSignal(signal).single<PitchSession>(),
  ]);
  if (session.error || !session.data) throw Error("Session unavailable");
  const offer = await firstBooking(session.data, signal);
  return attendanceReview(seats, participants, bookings, pitchTime(session.data, offer));
}

export async function runAttendanceReview() {
  const { data: job, error } = await db().rpc("claim_live_attendance_review").maybeSingle<Job>();
  if (error) throw Error("Review claim failed");
  if (!job) return { skipped: "nothing due" };

  const save = async (fields: { review?: Review; notified_at?: string; next_attempt_at?: string }) => {
    const { error } = await db().from("live_attendance_reviews").update(fields)
      .eq("event_id", job.event_id).eq("session_date", job.session_date)
      .eq("next_attempt_at", job.lease).is("notified_at", null).select("event_id").single();
    if (error) throw Error("Review update failed");
  };

  let review = job.review;
  if (!review && job.attempt !== null) {
    try { review = await collect(job); }
    catch {
      console.warn("[zoom-attendance] report unavailable", { event: job.slug, date: job.session_date, attempt: job.attempt });
      if (job.attempt < 7) return { retry: true, attempt: job.attempt };
    }
    if (review) await save({ review });
  }
  const sent = await postNotice(INTEL_CHANNEL, notice(job, review));
  if (!sent.ok) {
    await save({ next_attempt_at: new Date(Date.now() + 60_000).toISOString() });
    throw Error("Review notification failed");
  }
  await save({ notified_at: new Date().toISOString() });
  return { event: job.slug, date: job.session_date, counts: review?.counts ?? null };
}
