// Item 59b (D-221): the app's own check says "failing" on a database that is newer than its code, so a restore of a
// newer backup (or code put back by hand) is caught by the check the restore and the self-update wait for.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, type TestContext } from '../test/helpers';
import { beat } from '../lib/heartbeat';
import { selfCheck } from './health';

let ctx: TestContext;
before(async () => { ctx = await createTestContext(); });
after(async () => ctx.close());

test('the app\'s own check: ok on its own schema, failing on a schema one migration behind or ahead', async () => {
  beat(new Date());
  assert.equal(await selfCheck(ctx), 'ok');
  const q = (sql: string) => ctx.db.$client.query(sql);
  // A migration this code does not know: a backup or database from a newer version.
  await q(`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('from-a-newer-version', ${Date.now() + 86_400_000})`);
  assert.match(await selfCheck(ctx), /^failing: the database is from a newer version \(\d+ migrations applied, this version knows \d+\)$/);
  await q(`DELETE FROM drizzle.__drizzle_migrations WHERE hash = 'from-a-newer-version'`);
  assert.equal(await selfCheck(ctx), 'ok');
  // One missing: an older database the app has not migrated.
  const last = await q('SELECT id FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1');
  const id = (last.rows[0] as { id: number }).id;
  const saved = await q(`SELECT hash, created_at FROM drizzle.__drizzle_migrations WHERE id = ${id}`);
  await q(`DELETE FROM drizzle.__drizzle_migrations WHERE id = ${id}`);
  assert.match(await selfCheck(ctx), /^failing: \d+ of \d+ migrations applied$/);
  const row = saved.rows[0] as { hash: string; created_at: string };
  await ctx.db.$client.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)', [row.hash, row.created_at]);
});
