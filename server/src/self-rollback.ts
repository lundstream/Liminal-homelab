// Item 56: `node server/dist/cli.js self-rollback ...`, run by deploy/self-update.sh from the previous image when a new
// version failed its check (docs/self-update.md). The code that was known to work writes the reason into the job's
// snapshot and asks Proxmox to roll this VM back to it and start it. It is a composition root like index.ts (it builds
// the core executor from the providers) and touches the database only to read the Proxmox node's row and its token:
// no migration runs, so a database a newer version migrated forward is only read.
import { loadConfig, loadSecretKey } from './config';
import { createDb, closeDb } from './db';
import { SecretBox } from './lib/secretbox';
import { createLogger, errorMessage } from './lib/log';
import { systemClock, type AppContext } from './context';
import { createProviderRegistry } from './providers/registry';
import { CoreExecutor } from './executors/core';
import { createExecutorRegistry } from './executors/registry';
import { getTargetRow, refFor } from './services/targets';
import { ROLLED_BACK_MARK, SELF_SNAPSHOT, UUID } from './providers/self-guest';

/** Exit codes: 0 Proxmox took the rollback, 3 Proxmox did not answer (try again), 1 anything else. */
export async function selfRollback(argv: string[], opts: { ctx?: AppContext } = {}): Promise<number> {
  const arg = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? String(argv[i + 1] ?? '') : '';
  };
  const hypervisor = arg('hypervisor');
  const node = arg('node');
  const vmid = arg('vmid');
  const name = arg('snapshot');
  const uuid = arg('uuid');
  const reason = arg('reason').replace(/[\r\n]+/g, ' ').slice(0, 400);
  if (!UUID.test(hypervisor) || !/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(node) || !/^[0-9]{3,9}$/.test(vmid) || !SELF_SNAPSHOT.test(name) || !UUID.test(uuid)) {
    console.error('usage: self-rollback --hypervisor <target id> --node <node> --vmid <vmid> --snapshot liminal_self_<12 hex> --uuid <this machine\'s SMBIOS UUID> --reason <text>');
    return 1;
  }
  // The tests hand in their own context (the fake Proxmox); the command builds the real one.
  const own = !opts.ctx;
  let ctx = opts.ctx;
  let db: ReturnType<typeof createDb> | null = null;
  try {
    if (!ctx) {
      const cfg = loadConfig();
      db = createDb(cfg.databaseUrl, { max: 1 });
      const base = { cfg, db, box: new SecretBox(loadSecretKey(cfg)), log: createLogger('self-rollback'), clock: systemClock };
      ctx = { ...base, executors: createExecutorRegistry(db, [new CoreExecutor(base, createProviderRegistry({ fakes: 'off' }))]) } as unknown as AppContext;
    }
    const executors = ctx.executors;
    const t = await getTargetRow(ctx, hypervisor);
    if (t.kind !== 'proxmox') throw new Error('the hypervisor is not a Proxmox node');
    const { executor } = await executors.forZone(t.zoneId);
    const args = { uuid, node, vmid: Number(vmid), name };
    await executor.maintenance(refFor(t), 'self.note', { ...args, description: `${ROLLED_BACK_MARK} ${reason}` });
    const r = await executor.maintenance(refFor(t), 'self.rollback', args);
    console.log(`Proxmox rolls VM ${vmid} back to ${name} and starts it (task ${String(r.task)})`);
    return 0;
  } catch (err) {
    const msg = errorMessage(err);
    console.error(`self-rollback: ${msg}`);
    return /ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|timed out|socket hang up/i.test(msg) ? 3 : 1;
  } finally {
    if (own && db) await closeDb(db).catch(() => undefined);
  }
}
