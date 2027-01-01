// Read-only by default. Main obtains William's approval before using --apply.
import { parseArgs } from "node:util";
import { sweepInvitations } from "../src/lib/invitation-sweep.ts";

const { values } = parseArgs({ options: { apply: { type: "boolean", default: false } } });
const result = await sweepInvitations({ apply: values.apply, backfill: true, budgetMs: Infinity });
console.log(JSON.stringify({ mode: values.apply ? "apply" : "dry run", ...result }));
if (result.failed || result.truncated) process.exitCode = 1;
