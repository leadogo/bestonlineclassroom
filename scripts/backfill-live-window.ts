// Add only in_window_ailgl to existing contacts with an open AILG Live window.
import { syncLiveWindow } from "../src/lib/live-window.ts";

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--apply")) {
  throw Error("Usage: node scripts/backfill-live-window.ts [--apply]");
}
const result = await syncLiveWindow({ dry: !args.length, backfill: true });
console.log(JSON.stringify(result));
if (result.failed || result.truncated) process.exitCode = 1;
