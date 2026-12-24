import { holidayNotice, type Session } from "@/lib/daily-schedule";

/** Shown instead of the room or the open-link card on a holiday blackout date. */
export function HolidayNotice({ logoUrl, next, timezone }: { logoUrl: string | null; next: Session; timezone: string }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-room p-6 text-center text-ink">
      <div className="max-w-md">
        {logoUrl && <img src={logoUrl} alt="" className="mx-auto mb-8 h-9 w-auto opacity-90" />}
        <p className="text-lg font-medium text-balance">{holidayNotice(next, timezone)}</p>
      </div>
    </main>
  );
}
