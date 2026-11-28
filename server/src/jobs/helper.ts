// Installing or updating the Windows helper as a job (item 18d): every step and
// its output land in the job log, so a failed install shows the PowerShell call,
// its exit code and its full output. The owner starts it; nothing installs it
// on their behalf.
import { registerJobType, type StepDef } from './engine';

export const WINDOWS_HELPER = 'windows_helper';

interface HelperStatus {
  installed?: boolean;
  version?: string | null;
  bundled?: string;
}

const describe = (s: HelperStatus) => (s.installed ? `version ${s.version} installed` : 'not installed');

const steps: StepDef[] = [
  {
    key: 'check',
    title: 'Check the installed helper',
    inDryRun: true,
    async run(s) {
      const st = (await s.executor.maintenance(s.ref, 'helper-status', {}, s.io)) as HelperStatus;
      s.io.memo.before = st;
      await s.io.log(`Before: ${describe(st)}; this version of the app bundles ${st.bundled}`);
      // Item 66c (the second outside review): the one job that changes a machine without a safety net, said before it does.
      await s.setPlan({
        before: st, bundled: st.bundled,
        apply: `Write the helper ${st.bundled} to C:\\ProgramData\\LiminalHelper and register its scheduled task (SYSTEM, on demand only)`,
        safetyNet: 'None: installing the helper takes no snapshot or backup, and nothing is rolled back if it fails (a known exception, docs/known-limitations.md). It changes only its own folder and task; the uninstall script removes both',
        onFailure: 'The job fails and says what ran; the machine keeps whatever part of the helper was written. Run the install again, or the uninstall script',
      });
      return { kind: 'done', output: { ...st } };
    },
  },
  {
    key: 'install',
    title: 'Install the helper',
    changesMachine: true,
    async run(s) {
      const r = await s.executor.maintenance(s.ref, 'install-helper', {}, s.io);
      s.io.memo.installed = r.version;
      await s.io.log(`Installed helper version ${String(r.version)}`);
      return { kind: 'done', output: r };
    },
  },
  {
    key: 'verify',
    title: 'Verify the helper',
    async run(s) {
      const st = (await s.executor.maintenance(s.ref, 'helper-status', {}, s.io)) as HelperStatus;
      s.io.memo.after = st;
      if (!st.installed) throw new Error('After the install the helper is still not found (no VERSION file or no scheduled task)');
      if (st.version !== st.bundled) throw new Error(`After the install the helper reports version ${st.version}, expected ${st.bundled}`);
      await s.io.log(`Verified: helper ${st.version} and its scheduled task are present`);
      return { kind: 'done', output: { ...st } };
    },
  },
];

registerJobType({
  type: WINDOWS_HELPER,
  title: 'Windows helper install',
  steps,
  finish(memo, job) {
    const before = memo.before as HelperStatus | undefined;
    if (job.dryRun) return { status: 'succeeded', summary: `Checked: ${before ? describe(before) : 'unknown'}` };
    const after = memo.after as HelperStatus | undefined;
    return { status: 'succeeded', summary: `Helper ${after?.version ?? memo.installed} installed and verified` };
  },
});
