import { validZoomUrl, zoomAuth } from "./zoom-registration.ts";

export class VipZoomUnavailable extends Error {}

type Env = Record<string, string | undefined>;
export type Meeting = { meeting_id: string; occurrence_id: string };
type Person = { email: string; buyer: string; zoom_id: string | null };
type Registrant = { id: string; email: string; status: string; join_url?: string };

// Weekly covers the holiday gaps and the final three-week gap. Only occurrences
// matching 8:30 PM Eastern on a real Day 2 can have an approved buyer.
export const vipSeries = {
  topic: "AI Realtor Challenge VIP", type: 8, timezone: "America/New_York",
  start_time: "2027-01-12T20:30:00", duration: 30,
  recurrence: { type: 2, weekly_days: "3", repeat_interval: 1, end_times: 48 },
  settings: {
    approval_type: 1, registration_type: 2, waiting_room: true, join_before_host: false,
    allow_multiple_devices: false, registrants_confirmation_email: false, registrants_email_notification: false,
  },
};

const easternClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: vipSeries.timezone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function personalZoom(url: unknown, meeting: string): url is string {
  if (!validZoomUrl(url)) return false;
  const u = new URL(url);
  return u.pathname === "/j/" + meeting && !!u.searchParams.get("tk");
}

export function vipZoom(env: Env = process.env, send = fetch) {
  const auth = zoomAuth(env, send, [
    "meeting:read:meeting:admin", "meeting:write:registrant:admin", "meeting:update:registrant_status:admin",
    "meeting:read:list_registrants:admin", "meeting:read:registrant:admin",
  ]);
  const meeting_id = env.CHALLENGE_VIP_MEETING_ID ?? "";
  if (!auth || !/^\d{9,11}$/.test(meeting_id)) throw new VipZoomUnavailable("VIP Zoom unavailable");
  let access: ReturnType<typeof auth> | undefined;
  async function request(path: string, method = "GET", body?: object) {
    const options = await (access ??= auth!(AbortSignal.timeout(25000)));
    if (!options) throw Error("Zoom OAuth failed");
    const res = await send("https://api.zoom.us/v2/meetings/" + meeting_id + path, {
      ...options, method, body: JSON.stringify(body),
    });
    if ([400, 403, 404, 422].includes(res.status)) throw new VipZoomUnavailable("VIP Zoom request rejected");
    if (!res.ok) throw Error("VIP Zoom request failed " + res.status);
    return res.status === 204 ? null : res.json();
  }

  async function occurrence(starts: string) {
    const instant = Date.parse(starts);
    if (!Number.isFinite(instant) || easternClock.format(instant) !== vipSeries.start_time.slice(11)) {
      throw new VipZoomUnavailable("Wrong VIP start time");
    }
    const result = await request("");
    // Recurring Zoom meetings can omit the series duration. Always require
    // the exact duration on the selected occurrence below.
    if (String(result.id) !== meeting_id || result.type !== 8 ||
      (result.duration !== undefined && result.duration !== vipSeries.duration) ||
      Object.entries(vipSeries.settings).some(([k,v]) => result.settings?.[k] !== v)) throw new VipZoomUnavailable("Unsafe VIP meeting");
    const match = result.occurrences?.find((o: { start_time: string; duration: number; status: string }) =>
      o.status === "available" && o.duration === vipSeries.duration && Date.parse(o.start_time) === instant);
    if (!/^\d+$/.test(match?.occurrence_id ?? "")) throw new VipZoomUnavailable("Missing VIP occurrence");
    return { meeting_id, occurrence_id: String(match.occurrence_id) };
  }

  function registration(room: Meeting, person: Person) {
    if (room.meeting_id !== meeting_id || !/^\d+$/.test(room.occurrence_id)) throw new VipZoomUnavailable("Invalid VIP occurrence");
    const { email } = person;
    const query = "?occurrence_id=" + room.occurrence_id;
    async function find(status: "approved" | "pending") {
      const params = new URLSearchParams({ occurrence_id: room.occurrence_id, status, page_size: "300" });
      do {
        const page = await request("/registrants?" + params);
        const found = page.registrants.find((r: Registrant) => r.email?.toLowerCase() === email);
        if (found) return found as Registrant;
        if (!page.next_page_token) return null;
        params.set("next_page_token", page.next_page_token);
      } while (true);
    }
    async function change(id: string, action: "approve" | "cancel" | "deny") {
      await request("/registrants/status" + query, "PUT", { action, registrants: [{ id, email }] });
    }
    return {
      async approve(save: (id: string) => Promise<void>) {
        // Recover a lost response before creating or approving anything again.
        const existing = await find("approved");
        let id = existing?.id ?? (await find("pending"))?.id;
        if (!id) {
          const [first_name, ...rest] = person.buyer.trim().split(/\s+/);
          const result = await request("/registrants?occurrence_ids=" + room.occurrence_id, "POST", {
            email, first_name: first_name || "VIP", last_name: rest.join(" ") || "Guest",
            auto_approve: false, registrants_confirmation_email: false,
          });
          id = result.registrant_id;
        }
        if (!id || (person.zoom_id && person.zoom_id !== id)) throw new VipZoomUnavailable("Unexpected Zoom registrant");
        await save(id);
        if (!existing) await change(id, "approve");
        const approved: Registrant = await request("/registrants/" + encodeURIComponent(id));
        if (approved.id !== id || approved.email?.toLowerCase() !== email || approved.status !== "approved"
          || !personalZoom(approved.join_url, meeting_id)) throw Error("Missing personal Zoom URL");
        return approved.join_url;
      },
      async cancel() {
        const approved = await find("approved");
        const row = approved ?? await find("pending");
        if (!row) return; // Already cancelled, or the refund preceded registration.
        if (person.zoom_id && row.id !== person.zoom_id) throw Error("Wrong Zoom registrant");
        await change(row.id, approved ? "cancel" : "deny");
      },
    };
  }
  return { occurrence, registration };
}
