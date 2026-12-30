import type { Metadata } from "next";
import { headers } from "next/headers";
import { db } from "@/lib/db";
import { AILG_LIVE, CHALLENGE, CHALLENGE_NAME, KAI_LIVE, liveConfig, liveSession, signupEvent } from "@/lib/live-events";
import { nextSessionNote, onJoinHost } from "@/lib/live-links";

type Props = { searchParams: Promise<{ state?: string; event?: string }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { event } = await searchParams;
  return event === CHALLENGE && onJoinHost(await headers()) ? { title: CHALLENGE_NAME } : {};
}

const messages = {
  ended: ["This session has ended", "You can register for the next training below."],
  invalid: ["Find your join link", "This link didn’t work. Try your original link or open your calendar invite."],
  next: ["Your next session", "Next date coming soon."],
  pending: ["You’re in", "Your link will be ready shortly. Please open your original link again later."],
  unavailable: ["We couldn’t open your link", "Try your original link again in a minute."],
  lookup: ["Find your join link", "Use the private link you saved when you signed up or open your calendar invite."],
};

export default async function Home({ searchParams }: Props) {
  if (!onJoinHost(await headers())) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <p className="text-sm text-slate-400">Your session link is in your email and calendar invite.</p>
      </main>
    );
  }
  const { state: value, event: slug } = await searchParams;
  const state = typeof value === "string" && Object.hasOwn(messages, value) ? value as keyof typeof messages : "lookup";
  const event = state === "next" || state === "ended" || state === "pending" ? signupEvent(slug ?? null) ?? AILG_LIVE : AILG_LIVE;
  const next = state === "next" || state === "ended"
    ? await liveSession(db(), { event, by: state === "next" ? "end" : "start" }).catch(() => null) : null;
  const start = next?.details.session_start_iso;
  const early = state === "next" && start ? nextSessionNote(start) : null;
  const [title, note] = messages[state === "next" && start && !early ? "unavailable" : state];
  const date = state === "ended" && start && new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(start));
  return (
    <main className="grid min-h-dvh place-items-center bg-[#f4f7fb] px-5 py-10 text-[#0b1f33] scheme-light">
      <section className="w-full max-w-md overflow-hidden rounded-2xl border border-[#cbd5e0] bg-white shadow-sm">
        <div className="bg-[#0b1f33] p-6 sm:p-8">
          <p className="text-sm font-bold tracking-wide text-[#9cc8ee]">{event === CHALLENGE ? CHALLENGE_NAME : event === KAI_LIVE ? "Katherine AI Live" : "AI Appointments LIVE Training"}</p>
          <h1 className="mt-2 text-3xl leading-tight font-bold text-white">{title}</h1>
        </div>
        <div className="grid gap-5 p-6 sm:p-8">
          <p className="text-lg text-[#33475b]">{early ?? note}</p>
          {state === "ended" && <p className="font-bold">{date ? `Next session · ${date} ET` : "Next date coming soon"}</p>}
          {!early && <a href={"https://thefuturerealestateagent.com" + liveConfig[event].signup} className="inline-flex min-h-11 items-center justify-center font-bold text-[#215f94] underline underline-offset-4">
            Sign up for the training
          </a>}
        </div>
      </section>
    </main>
  );
}
