import Link from "next/link";
import { redirect } from "next/navigation";
import { Empty, PageHeader, td, th } from "../ui";
import { HOLD_MAX, SCALE_MAX, scoreboardRedirect, WINDOWS, windowOf, type ScoreRow, type Tag, type WindowKey } from "@/lib/ad-scoreboard";
import { loadScoreboard } from "@/lib/ad-scoreboard-data";
import { getTeamMember } from "@/lib/auth";

const cad = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 }));
const pct = (n: number | null) => (n === null ? "—" : `${(n * 100).toFixed(1)}%`);
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const tagStyle: Record<Tag, string> = { scale: "bg-emerald-500/15 text-emerald-300", hold: "bg-cta/15 text-cta", kill: "bg-live/15 text-live" };
const label: Record<WindowKey, string> = { "72h": "Last 72h", "7d": "7 days", "30d": "30 days" };

/** Cost per booked call per ad (LOG-23), the number the scale/hold/kill rule judges on. Admins only. */
export default async function AdScoreboard({ searchParams }: { searchParams: Promise<{ w?: string }> }) {
  const me = await getTeamMember();
  const away = scoreboardRedirect(me);
  if (away) redirect(away);
  const w = windowOf((await searchParams).w);
  const s = await loadScoreboard(w);
  const total = s.rows.reduce((t, r) => ({ spend: t.spend + (r.spend ?? 0), optins: t.optins + r.optins, booked: t.booked + r.booked }), { spend: 0, optins: 0, booked: 0 });
  const hasSpend = s.spendReadAt !== null;
  const cols: Array<[string, (r: ScoreRow) => React.ReactNode]> = [
    ["Spend", (r) => cad(r.spend)],
    ["Opt-ins", (r) => r.optins],
    ["Booked", (r) => r.booked],
    ["Book %", (r) => pct(r.bookPct)],
    ["Per opt-in", (r) => cad(r.perOptin)],
    ["Per booked call", (r) => cad(r.perBooked)],
  ];
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Ad scoreboard"
        subtitle={`${day(s.since)} – ${day(s.until)} (Edmonton days, the ad account's clock). Spend in CAD from Meta.`}
        action={
          <nav className="flex gap-1 rounded-lg border border-line p-1" aria-label="Window">
            {(Object.keys(WINDOWS) as WindowKey[]).map((k) => (
              <Link key={k} href={`/admin/ads?w=${k}`} aria-current={k === w ? "page" : undefined} className={`rounded-md px-3 py-1.5 text-sm font-bold ${k === w ? "bg-line text-ink" : "text-muted hover:text-ink"}`}>
                {label[k]}
              </Link>
            ))}
          </nav>
        }
      />
      <div className="flex flex-col gap-1 text-sm text-muted">
        <p>
          <b className="text-emerald-300">scale</b> at or under {cad(SCALE_MAX)} a booked call · <b className="text-cta">hold</b> to {cad(HOLD_MAX)} · <b className="text-live">kill</b> above that, or {cad(SCALE_MAX)}+ spent with nothing booked.
        </p>
        <p>Opt-ins are people, counted once in the window under the ad of their first sign-up in it.</p>
        {w === "72h" && <p>Bookings still landing: calls get booked 1–3 days after sign-up, so the newest days will grow.</p>}
        {s.spendNote && <p className="text-cta">{s.spendNote}</p>}
        {s.spendReadAt !== null && <p>Spend read {new Date(s.spendReadAt).toLocaleTimeString("en-US", { timeZone: s.tz, hour: "numeric", minute: "2-digit" })} Edmonton; refreshes every 15 minutes.</p>}
      </div>
      {s.rows.length === 0 ? (
        <Empty>No spend or sign-ups in this window.</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-panel">
              <tr>
                <th className={th}>Ad</th>
                {cols.map(([h]) => (
                  <th key={h} className={`${th} text-right`}>
                    {h}
                  </th>
                ))}
                <th className={th}>Call</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.map((r) => (
                <tr key={r.ad} className="border-t border-line tabular-nums">
                  <td className={`${td} font-bold`}>{r.ad}</td>
                  {cols.map(([h, f]) => (
                    <td key={h} className={`${td} text-right`}>
                      {f(r)}
                    </td>
                  ))}
                  <td className={td}>{r.tag ? <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${tagStyle[r.tag]}`}>{r.tag}</span> : <span className="text-muted">—</span>}</td>
                </tr>
              ))}
              <tr className="border-t border-line bg-panel font-bold tabular-nums">
                <td className={td}>All ads</td>
                {cols.map(([h, f]) => (
                  <td key={h} className={`${td} text-right`}>
                    {f({ ad: "", spend: hasSpend ? total.spend : null, optins: total.optins, booked: total.booked, bookPct: total.optins ? total.booked / total.optins : null, perOptin: hasSpend && total.optins ? total.spend / total.optins : null, perBooked: hasSpend && total.booked ? total.spend / total.booked : null, tag: null })}
                  </td>
                ))}
                <td className={td} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
