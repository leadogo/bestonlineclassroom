import { notFound, redirect } from "next/navigation";
import { getTeamMember } from "@/lib/auth";
import { adminReview, atOffer, releaseAttendance } from "@/lib/attendance-release";
import { btn, input, PageHeader, Stat, td, th } from "../../../ui";

function eastern(time: string | number) {
  return new Date(time).toLocaleTimeString("en-US", { timeZone: "America/New_York" });
}

export default async function AttendancePage({ params, searchParams }: {
  params: Promise<{ event: string }>;
  searchParams: Promise<{ date?: string | string[]; retry?: string }>;
}) {
  const { event } = await params;
  const { date, retry } = await searchParams;
  if (typeof date !== "string") notFound();
  const result = await adminReview(await getTeamMember({ readOnly: true }), event, date);
  if (!result) notFound();
  const { review, emails, version, ready, complete, offer, funnel } = result;
  const { counts: c, release } = review;
  const enabled = process.env.live_outcomes_enabled === "1";
  const path = `/admin/live/${event}/attendance?date=${date}`;

  async function confirm(form: FormData) {
    "use server";
    const ok = await releaseAttendance(await getTeamMember(), event, String(date), version, form);
    redirect(ok ? path : path + "&retry=1");
  }

  return (
    <div className="space-y-6">
      <PageHeader crumbs={[["Webinars", "/admin"]]} title="Attendance review" subtitle={event + " · " + date + " · Eastern time"} />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8">
        {[["Registered", c.registered], ["Joined", c.joined], ["No-show", c.noShow], ["Held", c.held],
          ["Attended", c.attended], ["Left early", c.leftEarly], ["Unmatched", c.unmatched], ["Booked", c.booked]
        ].map(([label, count]) => <Stat key={label} label={String(label)} value={count} />)}
      </div>
      <div className="space-y-2 text-sm">
        <p>Compare each visit with Zoom. Held seats receive no tags. A last exit before the pitch counts as left early. Without a pitch, every guest who joined counts as attended.</p>
        {!offer && funnel === "ailgl" && <p>Provisional results. Enter the actual offer time to recalculate before tags go out.</p>}
        {offer && <p>{release?.manual ? "Manual offer" : "First booking press or Zoom pitch post"} at {eastern(offer)} ET</p>}
        {!enabled && <p>Live outcome writes are off.</p>}
        {release ? <p role="status">{retry ? "Already released" : "Released"} by {release.by} at {eastern(release.at)} ET.</p>
          : ready ? <p>Eligible for automatic tagging.</p>
          : <p>Tags are on hold until an admin confirms the report.</p>}
        {!complete && <p role="alert">The registration list changed. Check the review before proceeding.</p>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-sm tabular-nums">
          <thead><tr>{["Registrant", "Visits (ET)", "Time in room", "Outcome", "At offer"].map(h => <th className={th} key={h}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{review.rows.map(r => (
            <tr key={r.registrant_id}>
              <td className={td}>{emails.get(r.registrant_id) ?? r.registrant_id}</td>
              <td className={td}>{r.intervals.map(([a, b]) => <div className="whitespace-nowrap" key={a}>{eastern(a)} – {eastern(b)}</div>)}</td>
              <td className={td}>{Math.floor(r.seconds / 60)}m {r.seconds % 60}s</td>
              <td className={td}>{r.unresolved ? "Held" : r.no_show ? "No-show" : [r.attended && "Attended", r.left_early && "Left early"].filter(Boolean).join(" · ")}</td>
              <td className={td}>{offer ? (atOffer(r.intervals, Date.parse(offer)) ? "Yes" : "No") : "—"}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!ready && enabled && complete && <form action={confirm} className="space-y-4">
        {retry && <p role="alert">Release failed. Recheck the list and the offer time within this session.</p>}
        {!offer && funnel === "ailgl" && <label className="block max-w-xs">Offer time (ET)
          <input name="time" className={input} type="time" step="1" required />
        </label>}
        <label className="block"><input type="checkbox" required name="matches" value="yes" /> I compared this list with Zoom and it matches.</label>
        <p className="text-sm text-muted">The next outcomes run will apply tags. Enabled automations can send messages.</p>
        <button className={btn}>Release tags for this session</button>
      </form>}
    </div>
  );
}
