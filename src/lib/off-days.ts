import { cache } from "react";
import { db } from "./db.ts";
import { BLACKOUT_DATES } from "./daily-schedule.ts";

// Share within one render. Route handlers pass the same snapshot to every decision.
export const offDays = cache(async (): Promise<readonly string[]> => {
  try {
    const { data, error } = await db().from("ailgr_off_days").select("date").order("date")
      .abortSignal(AbortSignal.timeout(1500));
    if (!error && data?.length && data.every(row => /^\d{4}-\d\d-\d\d$/.test(row.date))) {
      return data.map(row => row.date);
    }
  } catch {
    // The additive migration or database can be unavailable during deployment.
  }
  return BLACKOUT_DATES;
});
