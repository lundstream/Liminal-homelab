// Item 56: the app's update of itself as a job like any other (docs/self-update.md, D-217). The job's target is the
// Proxmox node the app's VM runs on; every Proxmox call goes through that node's executor as `self.*` actions, which
// check the VM's SMBIOS UUID against this machine's before they change anything (providers/self-guest.ts).
//
// The steps, and where they run: preflight, safety net and hand-over in the version that runs now; then the updater on
// the VM (root) installs the new version and checks it from outside; the wait and the check run in the new version when
// it came up. When the updater rolls the VM back, the VM starts again from the snapshot, in the middle of the safety-net
// step of the old version: that step finds its snapshot, reads the reason the updater wrote into its description, and
// the job ends "rolled back" with that reason.
import { eq } from 'drizzle-orm';
import { registerJobType, type StepDef } from './engine';
import { StopJob } from '../providers/guest-safety';
import { safetyNets } from '../db/schema';
import { getSetting } from '../services/settings';
import { readIdentity, readStatus, readTags, writeRequest, databaseIsLocal, SELF_UPDATE } from '../services/self-update';
import { selfCheck } from '../services/health';
import { ROLLED_BACK_MARK } from '../providers/self-guest';

type P = { tag: string; commit: string; remote: string; uuid: string; node: string; vmid: number; fromCommit: string; fromVersion: string };
const params = (s: { io: { params: Record<string, unknown> } }) => s.io.params as unknown as P;
const self = async (s: Parameters<StepDef['run']>[0], action: string, extra: Record<string, unknown> = {}) => {
  const p = params(s);
  return s.executor.maintenance(s.ref, action, { uuid: p.uuid, node: p.node, vmid: p.vmid, ...extra }, s.io);
};

const preflight: StepDef = {
  key: 'preflight',
  title: 'Preflight',
  inDryRun: true,
  async run(s) {
    const p = params(s);
    const id = readIdentity(s.ctx);
    if (!id) throw new StopJob('The updater on this machine does not answer (deploy/self-update.sh): nothing was changed', 'job_stopped');
    if (id.productUuid !== p.uuid) throw new StopJob('This machine\'s SMBIOS UUID is not the one the job was made for: nothing was changed', 'job_stopped');
    if (id.commit !== p.fromCommit) throw new StopJob(`The running commit is ${id.commit.slice(0, 12)}, not ${p.fromCommit.slice(0, 12)} as when the job was made: look for versions again`, 'job_stopped');
    if (!databaseIsLocal(s.ctx)) throw new StopJob('The database is not in this VM: a snapshot would not bring it back. Update by hand.', 'job_stopped');
    const tags = readTags(s.ctx);
    const t = tags?.origin === p.remote ? tags.tags.find((x) => x.tag === p.tag) : undefined;
    if (!t || !t.offered || t.commit !== p.commit) throw new StopJob(`${p.tag} is no longer a verified version at ${commit(p.commit)}: nothing was changed`, 'job_stopped');
    await s.io.log(`This machine is VM ${p.vmid} on ${p.node} (SMBIOS UUID ${p.uuid}), running ${p.fromVersion} at ${commit(p.fromCommit)}`);
    await s.io.log(`Update to ${p.tag} at ${commit(p.commit)}: verified by the machine (a descendant of the running commit, newer${t.signature === 'good' ? ', with a good signature' : '; tag signatures are not configured'})`);
    const c = await self(s, 'self.check');
    if (!c.canSnapshot) throw new StopJob(`The VM cannot be snapshotted (${String(c.reason)}): nothing was changed. The app does not update itself without its safety net.`, 'safety_net_failed');
    if ((c.missing as string[]).length) throw new StopJob(`The token lacks ${(c.missing as string[]).join(', ')} on /vms/${p.vmid}: nothing was changed`, 'safety_net_failed');
    await s.io.log('ok: Snapshot possible, and the token may snapshot, roll back and start this VM');
    await s.setPlan({
      apply: `Update the app from ${p.fromVersion} (${commit(p.fromCommit)}) to ${p.tag} (${commit(p.commit)}) with deploy/update.sh, by the updater on the VM`,
      safetyNet: `Proxmox snapshot of this app's own VM ${p.vmid} on ${p.node}, without RAM state`,
      // A list, as every job's plan has it (the job page joins it; a string crashed the page on the lab).
      health: ['from outside the app: the API answers', 'it runs the new commit', 'every migration is applied', 'the background work runs', 'three tries a minute apart'],
      onFailure: 'The previous version asks Proxmox to roll the VM back to the snapshot and start it; the reason is written into the snapshot',
    });
  },
};

const safetyNet: StepDef = {
  key: 'safety_net',
  title: 'Safety net',
  async run(s) {
    const p = params(s);
    const name = (s.io.memo.selfSnapshot as string | undefined) ?? `liminal_self_${s.job.id.replace(/-/g, '').slice(0, 12)}`;
    const retention = await getSetting(s.ctx, 'patch.snapshotRetentionHours');
    const record = async (hours: number) => {
      const [has] = await s.ctx.db.select({ id: safetyNets.id }).from(safetyNets).where(eq(safetyNets.jobId, s.job.id));
      if (!has) {
        await s.ctx.db.insert(safetyNets).values({
          jobId: s.job.id, targetId: s.target.id, hypervisorTargetId: s.target.id, node: p.node, vmid: p.vmid, guestType: 'qemu',
          kind: 'snapshot', ref: name, createdAt: s.io.now(), expiresAt: new Date(s.io.now().getTime() + hours * 3600_000),
        });
      }
    };
    if (s.io.memo.selfSnapshot) {
      // Resumed: after the app died here, or after the updater rolled this VM back to this very snapshot.
      const snaps = ((await self(s, 'self.snapshots')).snapshots as Array<{ name: string; description: string }>);
      const mine = snaps.find((x) => x.name === name);
      if (mine?.description.includes(ROLLED_BACK_MARK)) {
        const reason = mine.description.slice(mine.description.indexOf(ROLLED_BACK_MARK) + ROLLED_BACK_MARK.length).trim();
        s.io.memo.rolledBack = true;
        s.io.memo.unhealthy = reason;
        s.io.memo.safetyNet = { kind: 'snapshot', description: `Proxmox snapshot ${name}`, ref: { name, node: p.node, vmid: p.vmid, type: 'qemu' } };
        await s.io.saveMemo();
        await record(7 * 24);
        await s.io.log(`This VM was rolled back to ${name} by the updater: ${reason}`);
        return { kind: 'done', output: { safetyNet: `Proxmox snapshot ${name} (rolled back to it)` } };
      }
      if (mine) {
        // Item 67 (the session's review): the snapshot is there but the job never recorded finishing it. Either the app
        // restarted while it was taken, or the owner rolled the VM back to it by hand (docs/known-limitations.md, item 2):
        // going on would hand the version just rolled back from over to the updater again. So the job stops here, with
        // its snapshot kept for a week; the owner starts the update again if they want it.
        await record(7 * 24);
        throw new StopJob(`This VM has the job's snapshot ${name}, but the job never recorded that it finished taking it: the app was restarted while it was taken, or the VM was rolled back to it by hand. Nothing more was done and the update was not handed over; start it again if you want it. The snapshot is kept for a week.`, 'job_stopped');
      }
    }
    // The name is stored before Proxmox is asked, so the snapshot itself holds it: after a rollback the job knows it.
    s.io.memo.selfSnapshot = name;
    await s.io.saveMemo();
    await s.io.log(`Creating snapshot ${name} of this app's own VM ${p.vmid} on ${p.node} (without RAM state)`);
    await self(s, 'self.snapshot', { name, description: `Before the app updated itself from ${p.fromVersion} to ${p.tag} (job ${s.job.id}). Deleted automatically after its retention period.` });
    s.io.memo.safetyNet = { kind: 'snapshot', description: `Proxmox snapshot ${name}`, ref: { name, node: p.node, vmid: p.vmid, type: 'qemu' } };
    await s.io.saveMemo();
    await record(retention);
    await s.io.log(`Snapshot ${name} verified`);
    return { kind: 'done', output: { safetyNet: `Proxmox snapshot ${name}` } };
  },
};

const notRolledBack = (m: Record<string, unknown>) => !m.rolledBack;

const handOver: StepDef = {
  key: 'hand_over',
  title: 'Hand over to the updater',
  when: notRolledBack,
  changesMachine: true,
  async run(s) {
    const p = params(s);
    if (!s.io.memo.requestedAt) {
      writeRequest(s.ctx, 'update', { remote: p.remote, tag: p.tag, commit: p.commit, job: s.job.id, snapshot: String(s.io.memo.selfSnapshot), hypervisor: s.target.id, node: p.node, vmid: String(p.vmid) });
      s.io.memo.requestedAt = s.io.now().toISOString();
      await s.io.saveMemo();
      await s.io.log(`Asked the updater on this VM to install ${p.tag}; the app restarts on the new version`);
    }
    return { kind: 'done' };
  },
};

const update: StepDef = {
  key: 'update',
  title: 'Update',
  when: notRolledBack,
  async run(s) {
    const p = params(s);
    const st = readStatus(s.ctx);
    const mine = st && st.job === s.job.id;
    if (mine && st.state === 'updated' && st.to === p.commit) {
      await s.io.log(`The updater installed ${p.tag} and its check from outside passed (${st.at})`);
      return { kind: 'done' };
    }
    if (mine && st.state === 'refused') throw new StopJob(`The updater refused: ${st.reason ?? 'no reason given'}. Nothing was installed.`, 'job_stopped');
    if (mine && st.state === 'rollback_failed') throw new Error(`The new version failed and the rollback could not be asked for: ${st.reason ?? ''}. ${st.what ?? ''}`);
    // The app restarts during the update; if the wait outlives the updater by far, something stopped it.
    const since = Date.parse(String(s.io.memo.requestedAt ?? s.io.now().toISOString()));
    if (s.io.now().getTime() - since > 60 * 60_000) throw new Error('The updater has not finished within an hour; look at /etc/liminal/self-update/self-update.log on the VM');
    return { kind: 'wait', ms: 15_000, reason: st && mine ? `the updater: ${st.state}` : 'waiting for the updater' };
  },
};

const health: StepDef = {
  key: 'health',
  title: 'Health check',
  when: notRolledBack,
  async run(s) {
    const p = params(s);
    const c = await selfCheck(s.ctx);
    // Item 66b (written down in docs/known-limitations.md, not changed): when this check fails after the updater's check
    // from outside passed, nothing asks for the rollback. The failure says where the way back is.
    const back = `Nothing asked for a rollback: the snapshot ${String(s.io.memo.selfSnapshot ?? '')} is kept for a week. To go back, roll VM ${p.vmid} back to it in Proxmox (docs/known-limitations.md)`;
    if (s.ctx.cfg.build.commit !== p.commit) throw new Error(`The app runs ${commit(s.ctx.cfg.build.commit ?? 'an unknown commit')}, not ${commit(p.commit)}. ${back}`);
    if (c !== 'ok') {
      if (s.attempt < 6) return { kind: 'wait', ms: 20_000, reason: `its own check: ${c}` };
      throw new Error(`Its own check: ${c}. ${back}`);
    }
    await s.io.log(`ok: runs ${p.tag} at ${commit(p.commit)}; every migration applied; the background work runs`);
    return { kind: 'done' };
  },
};

const afterRollback: StepDef = {
  key: 'recheck',
  title: 'Health check after rollback',
  when: (m) => !!m.rolledBack,
  async run(s) {
    const p = params(s);
    const c = await selfCheck(s.ctx);
    if (c !== 'ok' && s.attempt < 6) return { kind: 'wait', ms: 20_000, reason: `its own check: ${c}` };
    s.io.memo.recheck = { ok: c === 'ok', detail: c };
    await s.io.saveMemo();
    await s.io.log(`${c === 'ok' ? 'ok' : 'FAILED'}: the app runs ${p.fromVersion} at ${commit(s.ctx.cfg.build.commit ?? '')} again; its own check: ${c}`);
    return c === 'ok' ? { kind: 'done' } : { kind: 'done', failed: `still not healthy after the rollback: ${c}` };
  },
};

const commit = (c: string) => c.slice(0, 12);

registerJobType({
  type: SELF_UPDATE,
  title: 'Update of the app itself',
  steps: [preflight, safetyNet, handOver, update, health, afterRollback],
  // Its rollback brings back the database of its snapshot: nothing else may run beside it (item 58).
  exclusive: true,
  // Its own snapshot first, always (item 63a: checked again right before the hand-over).
  needsSafetyNet: () => true,
  finish(memo, job) {
    const p = job.params as unknown as P;
    if (memo.rolledBack) {
      const ok = (memo.recheck as { ok?: boolean } | undefined)?.ok !== false;
      return { status: 'rolled_back', summary: `Rolled back to ${p.fromVersion}: ${String(memo.unhealthy ?? `${p.tag} failed its check`)}${ok ? '; healthy again' : '; still not healthy'}` };
    }
    return { status: 'succeeded', summary: `Updated to ${p.tag}; healthy` };
  },
});
