import { db, pageAll } from "@/lib/db";
import { CHALLENGE } from "@/lib/live-events";
import { challengeDay } from "@/lib/challenge-booking";
import { notFound } from "next/navigation";
import { PageHeader } from "../../ui";
import { snapshot } from "./actions";
import { Controls } from "./Controls";

export const maxDuration = 300;

export default async function LiveControlPage({ params, searchParams }: {
  params: Promise<{ event: string }>;
  searchParams: Promise<{ date?: string | string[] }>;
}) {
  const { event } = await params;
  const initial = await snapshot(event, (await searchParams).date);
  if (!initial) notFound();
  // snapshot has already checked admin access. Show names only, never access tokens.
  const priority = event === CHALLENGE && challengeDay(initial.date) === "d2"
    ? await pageAll<{ buyer: string }>((from, to) => db().from("challenge_vip").select("buyer")
      .eq("day2", initial.date).is("refunded_at", null).order("payment_id").range(from, to)).catch(() => null)
    : [];
  const when = new Date(initial.start).toLocaleString("en-US", {
    timeZone: "America/New_York", weekday: "long", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  return (
    <>
      <PageHeader crumbs={[["Webinars", "/admin"]]} title={initial.pitch.title} subtitle={when} />
      {priority === null ? <p>VIP roster unavailable.</p> : priority.length > 0 &&
        <p className="mb-4"><strong>Take VIP questions first</strong> · {priority.map(r => r.buyer || "Guest").join(", ")}</p>}
      <Controls key={event + initial.date} event={event} initial={initial} />
    </>
  );
}
