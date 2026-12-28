import { zoomAuth } from "./zoom-registration.ts";

export type Participant = {
  registrant_id?: string;
  user_email?: string;
  join_time?: string;
  leave_time?: string;
  status?: string;
};

// A recurring webinar ID alone returns the latest instance, which can be a
// different night. Occurrence IDs are opaque and survive schedule changes.
export async function zoomReport(webinar: string, occurrence: string, signal: AbortSignal): Promise<Participant[]> {
  const authorize = zoomAuth(process.env, fetch);
  if (!authorize || !/^\d+$/.test(webinar) || !occurrence) throw Error("Zoom configuration missing");
  const options = await authorize(signal);
  if (!options) throw Error("Zoom authentication failed");

  const read = async (path: string) => {
    const response = await fetch("https://api.zoom.us/v2/" + path, options);
    if (!response.ok) throw Error("Zoom report unavailable");
    return response.json();
  };

  const { webinars } = await read("past_webinars/" + webinar + "/instances");
  const matches = webinars.filter((row: { occurrence_id: string }) => row.occurrence_id === occurrence);
  if (matches.length !== 1 || !matches[0].uuid) throw Error("Missing or ambiguous webinar instance");
  const uuid: string = matches[0].uuid;
  const encoded = uuid.startsWith("/") || uuid.includes("//") ? encodeURIComponent(encodeURIComponent(uuid)) : encodeURIComponent(uuid);
  const query = new URLSearchParams({ page_size: "300", include_fields: "registrant_id" });
  const rows: Participant[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  for (;;) {
    const page = await read("report/webinars/" + encoded + "/participants?" + query);
    if (!Array.isArray(page.participants)) throw Error("Invalid Zoom page");
    rows.push(...page.participants);
    total ??= page.total_records;
    const cursor = page.next_page_token;
    if (!cursor) {
      if (total !== undefined && total !== rows.length) throw Error("Incomplete Zoom report");
      return rows;
    }
    if (typeof cursor !== "string" || seen.has(cursor)) throw Error("Invalid Zoom cursor");
    seen.add(cursor);
    query.set("next_page_token", cursor);
  }
}
