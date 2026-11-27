// Admin command line, run inside the app container:
//   docker compose exec app node server/dist/cli.js <command>
// Commands:
//   reset-password <username>   set a new random password and end all sessions
//   disable-2fa <username>      turn the second factor off (lost device) and end all sessions (item 55)
//   setup-token                 print the first-run setup token (only before setup)
import { loadConfig } from './config';
import { createDb, closeDb, runMigrations } from './db';
import { ensureSetupToken, userCount } from './auth/sessions';
import { disableSecondFactorFromConsole, resetPassword } from './auth/console';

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
        const r = await resetPassword(db, username);
        console.log(`New password for ${r.username}: ${r.password}\nChange it after signing in (Settings > Account).`);
        break;
      }
      case 'disable-2fa': {
        const username = args[0];
        if (!username) throw new Error('usage: disable-2fa <username>');
        const r = await disableSecondFactorFromConsole(db, username);
        console.log(r.wasOn
          ? `The second factor of ${r.username} is off and every session of ${r.username} has ended.\nSign in with the password, then set it up again with the new device (Settings > Account).`
          : `${r.username} had no second factor switched on. Every session of ${r.username} has ended.`);
        break;
      }
      case 'setup-token': {
        if ((await userCount(db)) > 0) throw new Error('setup is already complete');
        console.log(ensureSetupToken(cfg.dataDir));
        break;
      }
      default:
        console.log('commands: reset-password <username> | disable-2fa <username> | setup-token');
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
