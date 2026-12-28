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
  const when = new Date(initial.start).toLocaleString("en-US", {
    timeZone: "America/New_York", weekday: "long", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  return (
    <>
      <PageHeader crumbs={[["Webinars", "/admin"]]} title={initial.pitch.title} subtitle={when} />
      <Controls key={event + initial.date} event={event} initial={initial} />
    </>
  );
}
