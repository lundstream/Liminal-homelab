// Admin command line, run inside the app container:
//   docker compose exec app node server/dist/cli.js <command>
// Commands:
//   reset-password <username>   set a new random password and end all sessions
//   setup-token                 print the first-run setup token (only before setup)
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { loadConfig } from './config';
import { createDb, closeDb, runMigrations } from './db';
import { users } from './db/schema';
import { hashPassword } from './auth/password';
import { deleteUserSessions, ensureSetupToken, userCount } from './auth/sessions';
import { auditLog } from './db/schema';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const cfg = loadConfig();
  const db = createDb(cfg.databaseUrl, { max: 1 });
  try {
    await runMigrations(db);
    switch (cmd) {
      case 'reset-password': {
        const username = args[0];
        if (!username) throw new Error('usage: reset-password <username>');
        const [user] = await db.select().from(users).where(sql`lower(${users.username}) = lower(${username})`);
        if (!user) throw new Error(`no user named ${username}`);
        const pw = crypto.randomBytes(15).toString('base64url');
        await db.update(users).set({ passwordHash: await hashPassword(pw) }).where(sql`${users.id} = ${user.id}`);
        await deleteUserSessions(db, user.id);
        await db.insert(auditLog).values({ userId: null, action: 'auth.password_reset_cli', subjectType: 'user', subjectId: user.id });
        console.log(`New password for ${user.username}: ${pw}\nChange it after signing in (Settings > Account).`);
        break;
      }
      case 'setup-token': {
        if ((await userCount(db)) > 0) throw new Error('setup is already complete');
        console.log(ensureSetupToken(cfg.dataDir));
        break;
      }
      default:
        console.log('commands: reset-password <username> | setup-token');
        process.exitCode = cmd ? 1 : 0;
    }
  } finally {
    await closeDb(db);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
