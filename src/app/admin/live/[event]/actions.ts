"use server";

import { getTeamMember } from "@/lib/auth";
import { db } from "@/lib/db";
import { audience, canPreview } from "@/lib/live-control";
import { optedOutPhones } from "@/lib/sms-opt-out-store";

export async function snapshot(event: string, date?: string | string[]) {
  const member = await getTeamMember({ readOnly: true }).catch(() => null);
  if (Array.isArray(date) || !canPreview(member?.role, event, date)) return null;
  return audience(db(), date, optedOutPhones);
}
