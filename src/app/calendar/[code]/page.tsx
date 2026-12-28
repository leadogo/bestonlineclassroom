import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { calendarSessions, providers } from "@/lib/live-calendar";
import { liveEventsEnabled } from "@/lib/live-events";
import { linkSeat, onJoinHost } from "@/lib/live-links";
import { TOKEN_RE } from "@/lib/registrants";

export const metadata = {
  title: "Add your training to your calendar",
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};

export default async function CalendarPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!onJoinHost(await headers()) || !liveEventsEnabled() || !TOKEN_RE.test(code)) notFound();
  const session = await linkSeat(db(), code).catch(() => redirect("/?state=unavailable"));
  if (!session) redirect("/?state=invalid");
  const dates = await calendarSessions(db(), session.event_id).catch(() => redirect("/?state=unavailable"));
  if (!dates.length) redirect("/?state=ended");
  const when = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(dates[0].starts_at));

  return (
    <main className="grid min-h-dvh place-items-center bg-[#f4f7fb] px-5 py-10 text-[#0b1f33]">
      <section className="w-full max-w-md overflow-hidden rounded-2xl border border-[#cbd5e0] bg-white shadow-sm">
        <div className="bg-[#0b1f33] p-6 sm:p-8">
          <p className="text-sm font-bold tracking-wide text-[#9cc8ee]">{session.short_name}</p>
          <h1 className="mt-2 text-3xl leading-tight font-bold text-white">Add to your calendar</h1>
          <p className="mt-2 text-[#c7d2e0]">Next session · {when} ET</p>
        </div>
        <div className="grid gap-5 p-6 sm:p-8">
          <p>Each button downloads one calendar file with {dates.length === 1 ? "the upcoming session" : `all ${dates.length} upcoming sessions`}. Every date includes your private join link.</p>
          <div className="grid grid-cols-2 gap-3">
            {Object.entries(providers).map(([key, label]) => (
              <a key={key} rel="noreferrer" href={`/calendar/${code}/${key}`}
                className="flex min-h-14 items-center justify-center rounded-xl bg-[#215f94] font-bold text-white hover:bg-[#174572]">
                {label === "ICS" ? "Download ICS" : label}
              </a>
            ))}
          </div>
          <p className="text-sm text-[#475f78]">Open the .ics file in your calendar app or import it in Google Calendar or Outlook. Each date includes a 15-minute reminder.</p>
        </div>
      </section>
    </main>
  );
}
