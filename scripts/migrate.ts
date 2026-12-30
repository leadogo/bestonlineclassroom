// Applies every file in supabase/migrations/ that is not yet recorded, through Supabase's Management API
// (a personal access token in Doppler as SUPABASE_ACCESS_TOKEN). Run: npm run db:migrate
// ponytail: no Supabase CLI link tonight; the CLI (`supabase db push`) is the upgrade when the admin phase lands.
import { readdirSync, readFileSync } from "node:fs";

const ref = process.env.SUPABASE_PROJECT_REF;
const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!ref || !token) throw new Error("SUPABASE_PROJECT_REF and SUPABASE_ACCESS_TOKEN are required");

// 070 is also used by inserts outside the app. Keep one private copy of the
// FREA comma-separated list for the trigger, wall sync and device check.
function testPhonesSQL(value: string) {
  const phones = [...new Set(value.split(",").map(s => s.trim()).filter(Boolean))];
  if (phones.some(phone => !/^\+1[0-9]{10}$/.test(phone))) throw new Error("Invalid LIVE_TEST_PHONES. Expected +1 and ten digits.");
  return "delete from public.live_test_phones;\n" + (phones.length
    ? `insert into public.live_test_phones(phone) values ${phones.map(phone => `('${phone}')`).join(",")};` : "");
}

async function query(sql: string): Promise<unknown> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Management API ${res.status}: ${sql.includes("live_test_phones") ? "check migration 070" : body.slice(0, 500)}`);
  return body ? JSON.parse(body) : null;
}

// Update only this list after an environment change. Explicit blank clears it.
if (process.argv.includes("--sync-live-test-phones")) {
  if (process.env.LIVE_TEST_PHONES === undefined) throw new Error("LIVE_TEST_PHONES must be set");
  await query(`begin;\n${testPhonesSQL(process.env.LIVE_TEST_PHONES)}\ncommit;`);
  console.log("Updated live test phone exemptions");
  process.exit(0);
}

await query("create table if not exists public._migrations (name text primary key, applied_at timestamptz not null default now())");
const applied = new Set(((await query("select name from public._migrations")) as Array<{ name: string }>).map((r) => r.name));
const files = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql") && !f.endsWith(".rollback.sql")).sort();
for (const f of files) {
  if (applied.has(f)) { console.log("skip", f); continue; }
  // Defer data patches that require the optional 060 seed along with it.
  if (f === "060_live_sessions.sql" && !process.argv.includes("--after-live-deploy")) {
    console.log("Skipping 060. After deploying the Zoom exclusions, run npm run db:migrate -- --after-live-deploy");
    continue;
  }
  if (["082_ailg_live_registered.sql", "083_challenge_labels.sql"].includes(f) && !applied.has("060_live_sessions.sql")) {
    console.log("Skipping " + f + " until 060 seeds live events.");
    continue;
  }
  let sql = readFileSync(`supabase/migrations/${f}`, "utf8");
  if (f === "070_live_client_wall.sql" && process.env.LIVE_TEST_PHONES) {
    sql += "\n" + testPhonesSQL(process.env.LIVE_TEST_PHONES);
  }
  await query(`begin;\n${sql}\ninsert into public._migrations (name) values ('${f.replace(/'/g, "''")}');\ncommit;`);
  applied.add(f);
  console.log("applied", f);
}
console.log(`${applied.size} migration(s) on record`);
