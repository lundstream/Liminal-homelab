// Admin command line, run inside the app container:
//   docker compose exec app node server/dist/cli.js <command>
// Commands:
//   reset-password <username>   set a new random password and end all sessions
//   disable-2fa <username>      turn the second factor off (lost device) and end all sessions (item 55)
//   setup-token                 print the first-run setup token (only before setup)
//   self-rollback ...           item 56: run by deploy/self-update.sh from the previous image (docs/self-update.md)
import { loadConfig } from './config';
import { createDb, closeDb, runMigrations } from './db';
import { ensureSetupToken, userCount } from './auth/sessions';
import { disableSecondFactorFromConsole, resetPassword } from './auth/console';
import { selfRollback } from './self-rollback';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  // Item 65e (the second outside review): the demo image carries this command line too. In the demo every command is
  // refused before a database is opened: it would run migrations, reset a password or remove a second factor on
  // whatever database it is pointed at, without the refusals the web start has in demo mode.
  if (process.env.LIMINAL_DEMO === '1') {
    console.error('This is the demo: its administration commands are switched off. Install the app on a VM of your own to use them (README.md).');
    process.exitCode = 1;
    return;
  }
  // Item 56: before anything else, and without migrations: a newer version may have migrated the database.
  if (cmd === 'self-rollback') {
    process.exitCode = await selfRollback(args);
    return;
  }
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
