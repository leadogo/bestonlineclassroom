// Local only. Emit a Sheets batchUpdate body for Main to import once into a blank spreadsheet.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CHALLENGE_NAME } from "../src/lib/live-events.ts";

const booking = "https://app.iclosed.io/e/leadogo/book-more-showings-ai-private-community-access";
const site = "https://thefuturerealestateagent.com/live-training";
const funnels = [
  ["AILG Live", "ailg_live", 24, "LIVE: How To Get AI To Book Buyer & Seller Appointments For You", "AI Appointments LIVE Training"],
  ["Katherine AI Live", "kai_live", 46, "Katherine AI Live", "Katherine AI Live"],
  [CHALLENGE_NAME, "challenge", 44, CHALLENGE_NAME, CHALLENGE_NAME],
];
const columns = "date day funnel session start_et status zoom_webinar_id zoom_occurrence_id title short_name landing_url thankyou_url join_path bridge_offer booking_url presenter ad_campaign_prefix notes zoom_check".split(" ");
const settings = "funnel offer price whop_product booking_page deck_link ac_automation_id tag_prefix meta_naming_prefix pitch_offset_min".split(" ");

function tab(sheetId, title, header, rows) {
  return [
    { addSheet: { properties: { sheetId, title, gridProperties: { frozenRowCount: 1 } } } },
    { updateCells: {
      start: { sheetId, rowIndex: 0, columnIndex: 0 },
      rows: [header, ...rows].map(row => ({ values: row.map(value => ({
        userEnteredValue: typeof value === "string" ? { stringValue: value } : value,
        userEnteredFormat: { numberFormat: { type: "TEXT" } },
      })) })),
      fields: "userEnteredValue,userEnteredFormat.numberFormat",
    } },
  ];
}

export function seedDirectory(snapshot) {
  const sessions = [], config = [];
  for (const [name, key, count, title, short] of funnels) {
    // Historical Zoom exports use the pre-rename key.
    const webinar = snapshot[name] ?? (key === "challenge" &&
      (snapshot[CHALLENGE_NAME + ": Day 1 + Day 2"] ?? snapshot["2-Day Challenge"]));
    if (!webinar) throw Error("Missing webinar for " + name);
    const { id, occurrences } = webinar;
    const dates = Object.keys(occurrences).sort();
    if (!Number.isSafeInteger(id) || id <= 0 || dates.length !== count || new Set(Object.values(occurrences)).size !== count) {
      throw Error("Invalid webinar or occurrence count for " + name);
    }
    const live = key === "ailg_live";
    config.push([key, "", "", "", live ? booking : "", "", live ? "206" : "", "", "", "65"]);
    for (const [index, date] of dates.entries()) {
      const occurrence = occurrences[date];
      const day = new Date(date + "T00:00:00Z");
      if (!/^2027-\d\d-\d\d$/.test(date) || day.toISOString().slice(0, 10) !== date ||
          typeof occurrence !== "string" || !/^\d+$/.test(occurrence)) throw Error("Invalid Zoom row for " + name);
      const session = key === "challenge" ? (index % 2 ? "d2" : "d1") : "";
      if (session === "d2" && +day - Date.parse(dates[index - 1]) !== 86400000) throw Error("Unpaired Challenge dates");
      sessions.push([date, day.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }), key, session,
        "19:00", "On", String(id), occurrence, title, short, live ? site : "", live ? site + "/confirmed" : "",
        live ? "/<code>" : "", "", live ? booking : "", "William", "", ""]);
    }
  }
  sessions.sort((a, b) => a[0].localeCompare(b[0]));
  const rows = sessions.map((row, i) => {
    const n = i + 2;
    const [date, , key, , time, , webinar, occurrence] = row;
    const check = `=IF(AND(A${n}="${date}",C${n}="${key}",E${n}="${time}",G${n}="${webinar}",H${n}="${occurrence}"),"OK","Zoom says ${date} ${time} ET (${webinar}/${occurrence})")`;
    return [...row, { formulaValue: check }];
  });
  return { requests: [
    ...tab(5401, "Sessions", columns, rows),
    ...tab(5402, "Funnels", settings, config),
    { addProtectedRange: { protectedRange: {
      range: { sheetId: 5401, startColumnIndex: columns.length - 1, endColumnIndex: columns.length },
      description: "Zoom snapshot · replace on rebuild", warningOnly: false,
    } } },
  ] };
}

if (import.meta.main) {
  const path = process.argv[2] ?? join(homedir(), ".claude/lanes/data/zoom-2027/zoom-2027.json");
  console.log(JSON.stringify(seedDirectory(JSON.parse(readFileSync(path, "utf8")))));
}
