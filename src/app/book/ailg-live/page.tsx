import type { Metadata, Viewport } from "next";
import { Poppins } from "next/font/google";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { GuestInput } from "@/components/room/GuestInput";
import { bookingUrl, livePagesEnabled } from "@/lib/ailg-booking";
import { confirmation } from "@/lib/ailg-confirmation";
import { Scheduler } from "./Scheduler";

// Same self-hosted font and palette as /live-training.
const poppins = Poppins({ subsets: ["latin"], weight: ["400", "600", "700"], display: "swap" });
export const viewport: Viewport = { themeColor: "#0b1f33" };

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
  ["Prep page", "https://bookmoreshowings.com/before-your-call/ailg-live"],
];

function ReviewBar() {
  return (
    <nav aria-label="Review pages" className="flex flex-wrap items-center justify-center gap-x-5 bg-[#fff3c4] px-2 py-1 text-xs text-[#0b1f33]">
      <strong>Review mode: nothing is sent</strong>
      <div className="flex flex-wrap justify-center gap-x-3">
        {pages.map(([label, href]) => (
          <a key={href} href={href} className="inline-flex min-h-11 items-center underline underline-offset-2" aria-current={label === "Booking" ? "page" : undefined}>{label}</a>
        ))}
      </div>
    </nav>
  );
}

const field = "mt-1 min-h-11 w-full rounded-lg border border-[#cbd5e0] bg-white px-3 text-base font-normal text-[#0b1f33] placeholder:text-[#637487] focus:outline-2 focus:outline-[#357ebb]";

function ReviewScheduler() {
  return (
    <section className="rounded-2xl border border-[#cbd5e0] bg-white p-4 sm:p-6">
      <h2 className="mb-3 text-xl font-bold text-[#0b1f33]">Choose your time</h2>
      {/* No form, names, client state or action. The link works even without JS. */}
      <fieldset className="grid gap-3 text-sm font-semibold">
        <legend className="sr-only">Sample call details</legend>
        <div className="grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-2">
          <label>Day
            <select className={field}>
              <option>Wed, Jan 6</option>
              <option>Thu, Jan 7</option>
            </select>
          </label>
          <label>Time (ET)
            <select className={field} defaultValue="11:30 AM">
              <option>10:00 AM</option>
              <option>11:30 AM</option>
              <option>2:00 PM</option>
              <option>4:30 PM</option>
            </select>
          </label>
        </div>
        <label>Full name<GuestInput className={field} autoComplete="off" placeholder="Jordan Example" /></label>
        <label>Email<GuestInput className={field} type="email" autoComplete="off" placeholder="jordan@example.com" /></label>
        <label>Phone<GuestInput className={field} type="tel" autoComplete="off" placeholder="(202) 555-0142" /></label>
      </fieldset>
      <a href={confirmation} className="mt-4 flex min-h-14 items-center justify-center rounded-xl border-b-4 border-[#15803d] bg-[#22c55e] font-bold text-[#0b1f33] hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2">
        Book my call <span aria-hidden="true" className="ml-1">»</span>
      </a>
      <p className="mt-3 text-center text-xs text-[#52677d]">Sample times only. You can leave every field blank.</p>
    </section>
  );
}

// Main to confirm these figures before launch.
const marketReach = "910+ agents in 343 markets";

function CallDetails() {
  return (
    <section aria-label="About the call" className="grid gap-5 text-[15px] leading-relaxed">
      <div className="rounded-xl bg-[#fff3c4] p-4 text-[#0b1f33]">
        <h2 className="mb-1 text-lg leading-snug font-bold">First 10: Katherine AI included</h2>
        <p>The first 10 people who book, show up and join get Katherine AI included in their program.</p>
      </div>
      <div>
        <h2 className="mb-2 text-[22px] leading-tight font-bold text-[#0b1f33]">“Do you have agents in my market?”</h2>
        <p>We work with {marketReach}. On the call we check yours and tell you exactly who&apos;s there.</p>
      </div>
      <div>
        <h2 className="mb-2 text-[22px] leading-tight font-bold text-[#0b1f33]">“How much is it?”</h2>
        <p>It depends on your market and whether you want buyers, sellers or both. You&apos;ll see every option on the call, and monthly payments are available.</p>
      </div>
      <ul className="grid gap-2.5">
        {["You own your leads and your ad account", "No percentage of your commissions", "Works with the CRM you already use"].map(point => (
          <li key={point} className="flex items-start gap-2.5">
            <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-[#357ebb] text-sm font-bold text-white">✓</span>
            {point}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function BookingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const host = (await headers()).get("host")?.split(":")[0].toLowerCase().replace(/\.$/, "");
  if (host !== "join.bookmoreshowings.com") notFound();

  const live = livePagesEnabled();
  return (
    <div className={`${poppins.className} min-h-dvh bg-[#f4f7fb] text-[#33475b] scheme-light`}>
      {!live && <ReviewBar />}
      <main>
        <header className="bg-[#0b1f33] px-4 py-5 text-center text-white md:py-9">
          <p className="text-xs font-semibold tracking-[0.12em] text-[#9cc8ee] uppercase">AILG Live</p>
          <h1 className="mx-auto mt-2 max-w-3xl text-[25px] leading-tight font-bold text-balance md:text-[38px]">
            Pick A Time. We&apos;ll Map This Out For Your Market
          </h1>
          <p className="mt-3 text-[15px] font-semibold text-balance text-[#c7d2e0] md:text-base">
            A free 45-minute call. You&apos;ll see pricing, your options and whether it&apos;s a fit.
          </p>
        </header>
        <div className="mx-auto grid max-w-lg items-start gap-7 px-4 py-5 md:max-w-[960px] md:grid-cols-2 md:gap-10 md:px-6 md:py-9">
          {live ? <div><Scheduler href={bookingUrl(await searchParams)} /></div> : <ReviewScheduler />}
          <CallDetails />
        </div>
      </main>
    </div>
  );
}
