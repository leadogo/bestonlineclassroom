"use client";

import { useEffect, useState } from "react";
import type { Preview } from "@/lib/live-control";
import { snapshot } from "./actions";

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});

export function Controls({ event, initial }: { event: string; initial: Preview }) {
  const [view, setView] = useState<Preview | null>(initial);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    function schedule(current: Preview) {
      if (current.checked > current.end + 60 * 60_000) return;
      const untilOpen = current.start - 30 * 60_000 - current.checked;
      timer = setTimeout(refresh, Math.max(5000, Math.min(untilOpen, 3_600_000)));
    }
    async function refresh() {
      try {
        // Pin the occurrence even if the next session becomes available mid-poll.
        const next = await snapshot(event, initial.date);
        if (disposed) return;
        setView(next);
        if (next) schedule(next);
      } catch {
        if (disposed) return;
        setView(null);
        timer = setTimeout(refresh, 5000);
      }
    }
    schedule(initial);
    return () => { disposed = true; clearTimeout(timer); };
  }, [event, initial]);

  if (!view) return <p role="alert" className="py-6">Room data unavailable. Reload to check your access.</p>;
  if (view.feed === "outside") return <p className="py-6 text-muted">Room preview opens 30 minutes before the session and closes one hour after it ends.</p>;
  const fallback = view.feed === "clicks";
  const waiting = view.feed === "waiting";
  const early = view.checked >= view.start && view.checked < view.start + 15 * 60_000;
  return (
    <div className="max-w-2xl">
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-line py-7">
        <div>
          <h2 className="font-bold">Room now</h2>
          <p className="mt-2 text-6xl font-bold tabular-nums" aria-live="polite">{view.room ?? "—"}</p>
        </div>
        <div className="text-sm tabular-nums text-muted">
          {view.lastDelivery && <p>Last Zoom update · {clock.format(view.lastDelivery)}</p>}
          <p>Checked · {clock.format(view.checked)}</p>
        </div>
      </section>
      {waiting && <p role="status" className="pt-5 text-cta">Waiting for the first Zoom update. Attendance is unconfirmed.</p>}
      {fallback && <p role="status" className="pt-5 text-cta">Zoom feed unavailable. The booking preview uses this session’s join clicks. No-shows are unknown.</p>}
      {!waiting && view.booking === null && <p role="alert" className="pt-5 text-cta">Couldn’t verify recipients. Previews unavailable.</p>}
      <h2 className="mt-7 font-bold">Audience preview</h2>
      <p className="mt-1 text-sm text-muted">Read only. Sending and Zoom controls are off.</p>
      <dl className="mt-3 divide-y divide-line rounded-xl border border-line bg-panel px-4">
        <div className="flex items-center justify-between gap-4 py-4">
          <dt>Send booking link<p className="text-sm text-muted">{fallback ? "Eligible join-link visitors" : "Eligible attendees in Zoom"}</p></dt>
          <dd className="text-2xl font-bold tabular-nums">{view.booking ?? "—"}</dd>
        </div>
        <div className="flex items-center justify-between gap-4 py-4">
          <dt>Re-send join link to no-shows<p className="text-sm text-muted">{early ? "Eligible registrants who never joined" : "First 15 minutes only"}</p></dt>
          <dd className="text-2xl font-bold tabular-nums">{view.noShows ?? "—"}</dd>
        </div>
      </dl>
    </div>
  );
}
