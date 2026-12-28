"use server";

import { getTeamMember } from "@/lib/auth";
import { db } from "@/lib/db";
import { audience, canPreview, type Operation, type Confirmation } from "@/lib/live-control";
import { optedOutPhones } from "@/lib/sms-opt-out-store";
import { after } from "next/server";
import { runPress } from "@/lib/live-dispatch";

export async function snapshot(event: string, date?: string | string[]) {
  const member = await getTeamMember({ readOnly: true }).catch(() => null);
  if (Array.isArray(date) || !canPreview(member?.role, event, date)) return null;
  return audience(db(), date, optedOutPhones);
}

export async function press(event: string, date: string, action: Operation | "remove", confirmed: Confirmation | null) {
  const actor = await getTeamMember({ readOnly: true }).catch(() => null);
  return runPress(db(), actor, event, date, action, confirmed, optedOutPhones, after);
}
