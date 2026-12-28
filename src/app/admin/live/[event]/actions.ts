"use server";

import { getTeamMember } from "@/lib/auth";
import { db } from "@/lib/db";
import { loadControl, canPreview, type Operation, type Confirmation } from "@/lib/live-control";
import { optedOutPhones } from "@/lib/sms-opt-out-store";
import { challengeDay } from "@/lib/challenge-booking";
import { CHALLENGE } from "@/lib/live-events";
import { controlPitch } from "@/lib/live-pitch";
import { after } from "next/server";
import { zoomDesk, postLink } from "@/lib/zoom-desk";
import { runPress } from "@/lib/live-dispatch";

export async function snapshot(event: string, date?: string | string[]) {
  const member = await getTeamMember({ readOnly: true }).catch(() => null);
  if (Array.isArray(date) || !canPreview(member?.role, event, date)) return null;
  const control = await loadControl(db(), date, optedOutPhones, new Date(), process.env, event);
  if (!control) return null;
  const term = event === CHALLENGE ? challengeDay(control.session.day, control.session.directoryDay) : undefined;
  return { ...control.view, zoom: await zoomDesk(db(), event, control.session, new Date(), process.env), pitch: controlPitch(event, process.env, term) };
}

export async function press(event: string, date: string, action: Operation | "remove", confirmed: Confirmation | null) {
  const actor = await getTeamMember({ readOnly: true }).catch(() => null);
  return runPress(db(), actor, event, date, action, confirmed, optedOutPhones, after);
}

export async function share(event: string, date: string, key: string, message: string) {
  const actor = await getTeamMember({ readOnly: true }).catch(() => null);
  if (event === CHALLENGE && key === "pitch") {
    return runPress(db(), actor, event, date, "booking", { scope: message, count: 1 }, optedOutPhones, after);
  }
  return postLink(db(), actor?.role, event, date, key, message);
}
