import assert from "node:assert/strict";
import test from "node:test";

test("082 and 083 wait for the optional live seed and run in order on the same pass as 060", async t => {
  process.env.SUPABASE_PROJECT_REF = "fixture";
  process.env.SUPABASE_ACCESS_TOKEN = "fixture";
  delete process.env.LIVE_TEST_PHONES;
  const writes: string[] = [];
  t.mock.method(console, "log", () => {});
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { query } = JSON.parse(String(init.body));
    const migration = query.match(/insert into public\._migrations \(name\) values \('(060|082|083)_/);
    if (migration) writes.push(migration[1]);
    return Response.json([]);
  });
  const runner = new URL("../../scripts/migrate.ts", import.meta.url);
  await import(runner.href);
  assert.deepEqual(writes, []);
  process.argv.push("--after-live-deploy");
  try {
    await import(runner.href + "?seed");
    assert.deepEqual(writes, ["060", "082", "083"]);
  } finally { process.argv.pop(); }
});
