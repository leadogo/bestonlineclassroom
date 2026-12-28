"use client";

import { useEffect, useState } from "react";
import type { Send, Operation, Confirmation } from "@/lib/live-control";
import { pollRoom } from "@/lib/live-control-poll";
import { btn, btnQuiet, btnDanger } from "../../ui";
import { press, share, snapshot } from "./actions";

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});
type Preview = NonNullable<Awaited<ReturnType<typeof snapshot>>>;

export function Controls({ event, initial }: { event: string; initial: Preview }) {
  const [view, setView] = useState<Preview | null>(initial);
  const [last, setLast] = useState(initial.room === null ? null : initial);
  const [stale, setStale] = useState(false);
  const [paused, setPaused] = useState(false);
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState<{ action: Send; op: Operation; key: Confirmation } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let disposed = false;
    if (initial.checked > initial.end + 3_600_000) return;
    const delay = retry ? 0 : Math.max(5000, Math.min(initial.start - 1_800_000 - initial.checked, 3_600_000));
    const stop = pollRoom(document, async () => {
      try {
        const next = await snapshot(event, initial.date);
        if (disposed) return "stop";
        setView(next);
        if (!next) return "stop";
        setConfirm(old => old && next.keys?.[old.op].count && next.keys[old.op].scope === old.key.scope && next.sends && !next.disabled[old.action] ? old : null);
        setStale(false);
        if (next.room !== null) setLast(next);
        if (next.checked > next.end + 3_600_000) return "stop";
        if (event !== "challenge" && (next.feed === "clicks" || (next.feed === "zoom" && !next.keys))) return "failed";
        return "success";
      } catch {
        if (!disposed) { setStale(true); setConfirm(null); }
        return "failed";
      }
    }, () => setPaused(true), delay);
    return () => { disposed = true; stop(); };
  }, [event, initial, retry]);

  if (!view) return <p role="alert" className="py-6">Room unavailable. Reload to check your access.</p>;
  const { label, noun, link, chatOnly } = view.pitch;
  const labels = { booking: label, rejoin: "Re-send join link to no-shows", remove: "Remove Kaitlyn" };
  const outside = view.feed === "outside";
  const fallback = view.feed === "clicks";
  const challenge = event === "challenge";
  const { posts, links } = view.zoom;
  const present = stale || paused ? null : view.zoom.present;
  const prior = stale || fallback;
  const show = prior ? last : view;
  function refresh() {
    setPaused(false);
    setConfirm(null);
    setRetry(n => n + 1);
  }
  async function submit(action: Operation | "remove" | typeof links[number], key: Confirmation | null) {
    setBusy(true);
    setConfirm(null);
    setNotice("");
    try {
      setNotice(typeof action === "string" ? await press(event, initial.date, action, key)
        : await share(event, initial.date, action.key, action.message));
    } catch {
      setNotice("Couldn’t verify the result. Check Zoom and the log before trying again.");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  function sendButton(action: Send, op: Operation) {
    const key = view?.keys?.[op];
    const disabled = !view?.sends || !key?.count || busy || stale || !!view.disabled[action];
    if (op !== action && (!key?.count || chatOnly)) return null;
    if (!disabled && confirm?.op === op && confirm.key.scope === key.scope) {
      return <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setConfirm(null)} className={btnQuiet}>Cancel</button>
        <button type="button" onClick={() => submit(op, confirm.key)} className={btn}>
          {chatOnly && action === "booking" ? "Yes, post in Zoom chat" : <>Yes, {op === action ? "send" : "re-send"} to {confirm.key.count}</>}
        </button>
      </div>;
    }
    return <button type="button" disabled={disabled} onClick={() => key && setConfirm({ action, op, key })}
      className={op === "booking" ? btn : btnQuiet}>{op === action ? labels[action] : `Re-send to failures (${key?.count})`}</button>;
  }

  return (
    <div className="max-w-2xl">
      {outside ? <p className="py-6 text-muted">Controls open 30 minutes before the session and close one hour after it ends.</p> : <>
        <div className="flex flex-wrap items-center justify-between gap-2 py-4">
          <div role="status" className="text-sm font-bold">
            {present === null ? <p className="text-muted">Kaitlyn status unknown</p> :
              present ? <p className="text-emerald-400">Kaitlyn in room</p> :
                <p className="text-red-400">Kaitlyn not in room</p>}
            {!present && <p className="font-normal text-muted">Check Zoom and paste the link manually.</p>}
          </div>
          <button type="button" className={btnDanger} disabled={!view.bot || busy} onClick={() => submit("remove", null)}>Remove Kaitlyn</button>
        </div>
        {present && links.length > 0 && <div className="mb-4 flex flex-wrap gap-2">
          {links.map(item => <button type="button" className={btnQuiet} key={item.key} disabled={busy}
            onClick={() => { if (window.confirm("Post to everyone in Zoom chat?\n\n" + item.message)) submit(item, null); }}>
            {item.label} · Zoom only
          </button>)}
        </div>}
        {paused && <button type="button" onClick={refresh} className={btnQuiet + " mt-3"}>Updates paused · Retry</button>}
        {!challenge && <>
        <section className="flex flex-wrap items-end justify-between gap-4 border-b border-line py-6">
          <div>
            <h2 className="font-bold">{prior ? "Last known room count" : "Room now"}</h2>
            <p className="mt-2 text-6xl font-bold tabular-nums" aria-live="polite">{show?.room ?? "—"}</p>
          </div>
          <div className="text-sm tabular-nums text-muted">
            {show?.lastDelivery && <p>Last Zoom update · {clock.format(show.lastDelivery)}</p>}
            {show && <p>Checked · {clock.format(show.checked)}</p>}
          </div>
        </section>
        {stale ? <p role="alert" className="pt-4 text-cta">Refresh failed. The last count may be out of date.</p> :
          fallback ? <p role="alert" className="pt-4 text-cta">Zoom feed unavailable. {chatOnly ? "Chat posting is paused." : <>{noun} uses this session’s join clicks.</>} No-shows are unknown.</p> :
          view.feed === "waiting" ? <p role="status" className="pt-4 text-cta">Waiting for the first Zoom update.</p> :
          !view.keys && <p role="alert" className="pt-4 text-cta">Couldn’t verify recipients. Sending paused.</p>}
        <h2 className="mt-6 font-bold">{view.sends ? "Send links" : "Audience preview"}</h2>
        {!view.sends && <p className="mt-1 text-sm text-muted">Sending is off.</p>}
        <div className="mt-3 divide-y divide-line rounded-xl border border-line bg-panel px-4">
          {(["booking", "rejoin"] as const).map(action => {
            if (action === "booking" && links.some(item => item.key === "pitch")) return null;
            const count = action === "booking" ? view.booking : view.noShows;
            return <div key={action} className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div>
                {chatOnly ? <>
                  <p className="font-bold">{action === "booking" ? "Zoom chat only" : "No-show reminders"}</p>
                  {action === "booking" && <p className="text-sm text-muted">Texts and emails are paused.</p>}
                </> : <>
                  <p className="font-bold tabular-nums">{stale ? "—" : count ?? "—"} eligible for first send</p>
                  <p className="text-sm text-muted">{action === "booking" ? fallback ? "Join clicks only" : "Currently in Zoom" :
                    "Never joined · First 15 minutes only"}</p>
                </>}
                {view.disabled[action] && <p className="text-sm text-muted">{view.disabled[action]}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                {sendButton(action, action)}
                {sendButton(action, action === "booking" ? "retryBooking" : "retryRejoin")}
              </div>
            </div>;
          })}
        </div>
        </>}
        {link && <label className="block text-sm text-muted">{noun} link for chat
          <input className="mt-1 block w-full rounded-lg border border-line bg-panel p-3 text-ink" readOnly value={link} onFocus={e => e.target.select()} />
        </label>}
      </>}
      <p role="status" className="mt-4 text-cta">{notice}</p>
      <h2 className="mt-6 font-bold">Kaitlyn’s Zoom posts</h2>
      {posts === null ? <p>Post log unavailable.</p> : !posts.length ? <p className="text-sm text-muted">No confirmed posts.</p> :
        <ol className="divide-y divide-line text-sm">
          {posts.map((post, i) => <li className="py-3 [overflow-wrap:anywhere]" key={i}>
            <time className="text-muted">{clock.format(Date.parse(post.posted_at))}</time>
            <p>{post.message}</p>
          </li>)}
        </ol>}
      {!challenge && <>
      <h2 className="mt-6 font-bold">Send log</h2>
      {!chatOnly && <p className="text-sm text-muted">Counts show requests accepted by ActiveCampaign. Delivery can take longer.</p>}
      {!view.history.length && <p className="mt-3 text-sm">No actions yet.</p>}
      <ol className="divide-y divide-line">
        {view.history.map((entry, i) => <li key={i} className="py-3 text-sm">
          <p>{entry.actor_name} · {clock.format(Date.parse(entry.pressed_at))} · {labels[entry.action]}{entry.retry && " · Re-send to failures"}</p>
          {entry.action !== "remove" && entry.confirmed > 0 && <p>Sent to {entry.accepted} of {entry.confirmed}
            {entry.errors > 0 && <span className="text-cta"> · {entry.errors} failed</span>}
            {entry.confirmed - entry.accepted - entry.errors - entry.pending > 0 &&
              <span> · {entry.confirmed - entry.accepted - entry.errors - entry.pending} skipped</span>}
          </p>}
          {entry.chat === null && <p className="text-muted">{chatOnly && entry.action === "booking" ? "Awaiting Zoom." : "Awaiting results. Recipients reserved."}</p>}
          {entry.chat !== null && entry.pending > 0 && <p className="text-cta">Check {entry.pending} unverified results in ActiveCampaign.</p>}
          {entry.chat === "failed" && <p className="text-cta">{entry.action === "remove" ? "Remove Kaitlyn manually in Zoom." : "Kaitlyn not in room or chat failed. Paste the link manually."}</p>}
          {entry.chat === "posted" && <p>Posted in chat</p>}
          {entry.chat === "removed" && <p>Removal requested</p>}
        </li>)}
      </ol>
      </>}
    </div>
  );
}
