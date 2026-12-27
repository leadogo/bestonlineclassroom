import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { GuestInput } from "@/components/room/GuestInput";
import { bookingUrl, livePagesEnabled } from "@/lib/ailg-booking";
import { confirmation } from "@/lib/ailg-confirmation";
import { Scheduler } from "./Scheduler";

export const metadata: Metadata = {
  title: "Book a call | AI Appointments LIVE Training",
  description: "Choose a time to talk with Book More Showings.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const training = "https://thefuturerealestateagent.com/live-training";
const pages = [
  ["Sign-up", training],
  ["Offer", training + "/kit"],
  ["Confirmed", training + "/confirmed"],
  ["Booking", "https://join.bookmoreshowings.com/book/ailg-live"],
  ["After booking", confirmation],
];

function ReviewBar() {
  return (
    <nav aria-label="Review pages" className="flex flex-wrap items-center justify-center gap-x-5 bg-[#fff3c4] px-2 py-1 text-xs text-[#0b1f33]">
      <strong>Review mode: nothing is sent</strong>
      <div className="flex flex-wrap justify-center gap-x-3">
        {pages.map(([label, href]) => (
          <a key={href} href={href} className="py-2 underline underline-offset-2" aria-current={label === "Booking" ? "page" : undefined}>{label}</a>
        ))}
      </div>
    </nav>
  );
}

const selectStyle = "mt-2 min-h-12 w-full rounded-xl border border-line bg-room px-2 text-base font-normal";

function ReviewScheduler() {
  return (
    <section className="mx-auto max-w-md rounded-2xl border border-line bg-panel p-5 shadow-[0_20px_60px_rgba(0,0,0,0.45)] sm:p-6">
      {/* No form, names, client state or action. The link works even without JS. */}
      <fieldset className="grid gap-4 text-sm font-bold">
        <legend className="sr-only">Sample call details</legend>
        <div className="grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-3">
          <label>Day
            <select className={selectStyle}>
              <option>Wed, Jan 6</option>
              <option>Thu, Jan 7</option>
            </select>
          </label>
          <label>Time (ET)
            <select className={selectStyle}>
              <option>11:30 AM</option>
              <option>1:00 PM</option>
              <option>3:30 PM</option>
            </select>
          </label>
        </div>
        <label>Full name<GuestInput autoComplete="off" placeholder="Jordan Example" /></label>
        <label>Email<GuestInput type="email" autoComplete="off" placeholder="jordan@example.com" /></label>
        <label>Phone<GuestInput type="tel" autoComplete="off" placeholder="(202) 555-0142" /></label>
      </fieldset>
      <a href={confirmation} className="mt-5 flex min-h-13 items-center justify-center rounded-xl bg-brand-deep text-lg font-bold text-white hover:bg-brand focus-visible:ring-4 focus-visible:ring-white/50">
        Book my call
      </a>
      <p className="mt-3 text-center text-sm text-muted">Sample times only. You can leave every field blank.</p>
    </section>
  );
}

export default async function BookingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const host = (await headers()).get("host")?.split(":")[0].toLowerCase().replace(/\.$/, "");
  if (host !== "join.bookmoreshowings.com") notFound();

  const live = livePagesEnabled();
  return (
    <>
      {!live && <ReviewBar />}
      <main className="mx-auto max-w-4xl px-4 py-5 sm:py-10">
        <header className="mb-5 text-center">
          <p className="text-sm font-bold text-muted">AI Appointments LIVE Training</p>
          <h1 className="mt-1 text-3xl font-bold text-balance sm:text-4xl">Book your 45-minute call</h1>
          <p className="mt-2 text-base text-muted">See if Book More Showings is right for you.</p>
        </header>
        {live ? <Scheduler href={bookingUrl(await searchParams)} /> : <ReviewScheduler />}
      </main>
    </>
  );
}
