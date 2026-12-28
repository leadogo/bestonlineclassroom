// Dry run by default. Run once, only after Zoom and host approval.
import { vipSeries } from "../src/lib/vip-zoom.ts";
import { zoomAuth } from "../src/lib/zoom-registration.ts";

if (process.argv[2] !== "--apply") {
  console.log(JSON.stringify(vipSeries, null, 2));
} else {
  const host = process.env.CHALLENGE_VIP_HOST;
  if (!host || process.env.CHALLENGE_VIP_MEETING_ID) throw Error("Supply the host for a new series only");
  const options = await zoomAuth(process.env, fetch)?.(AbortSignal.timeout(15000));
  if (!options) throw Error("Zoom OAuth failed");
  const response = await fetch("https://api.zoom.us/v2/users/" + encodeURIComponent(host) + "/meetings", {
    ...options, method: "POST", body: JSON.stringify(vipSeries),
  });
  if (!response.ok) throw Error("Check Zoom before retrying " + response.status);
  console.log("CHALLENGE_VIP_MEETING_ID=" + (await response.json()).id);
}
