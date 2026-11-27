// The top of the overview (item 11): one verdict for the whole homelab, the
// facts under it, and what needs attention, each with where to look.
import { Link } from '../router';
import { TimeAgo, formatDate } from './ui';

export interface AttentionItem {
  key: string;
  severity: 'critical' | 'warning';
  title: string;
  detail: string;
  link: string;
}

export interface StatusData {
  onPlan: boolean;
  items: AttentionItem[];
  facts: {
    targets: number;
    containers: number;
    upToDate: number;
    waiting: number;
    due: number;
    nextWindow: string | null;
    jobsActive: number;
    lastJob: { id: string; status: string; targetName: string | null; finishedAt: string } | null;
    lastCollectedAt: string | null;
    findingsWithFix: number;
  };
}

export function StatusSummary({ data }: { data: StatusData }) {
  const f = data.facts;
  const critical = data.items.some((i) => i.severity === 'critical');
  const empty = f.targets === 0;
  const verdict = empty ? 'Nothing to watch yet: add your Proxmox node or a first machine under Machines.'
    : data.onPlan ? 'Everything is on plan.' : `${data.items.length} ${data.items.length === 1 ? 'thing needs' : 'things need'} attention.`;
  const facts = [
    `${f.targets} machine${f.targets === 1 ? '' : 's'}`,
    `${f.containers} container${f.containers === 1 ? '' : 's'}`,
    f.upToDate ? `${f.upToDate} up to date` : '',
    f.waiting ? `${f.waiting} waiting for their ring delay` : '',
    f.due ? `${f.due} due${f.nextWindow ? `, next window ${formatDate(f.nextWindow)}` : ''}` : '',
    f.jobsActive ? `${f.jobsActive} job${f.jobsActive === 1 ? '' : 's'} running` : '',
  ].filter(Boolean);
  return (
    <section className={`status card ${empty ? 'empty' : data.onPlan ? 'on-plan' : critical ? 'critical' : 'attention'}`} aria-label="Status">
      <div className="status-head">
        <span className="status-dot" aria-hidden="true" />
        <h1 className="status-verdict">{verdict}</h1>
      </div>
      <p className="status-facts small muted">
        {facts.join(' · ')}
        {f.lastCollectedAt && <> · checked <TimeAgo value={f.lastCollectedAt} /></>}
        {f.lastJob && (
          <> · last patch job <Link to={`/jobs/${f.lastJob.id}`}>{f.lastJob.status.replace('_', ' ')}</Link> <TimeAgo value={f.lastJob.finishedAt} /></>
        )}
      </p>
      {data.items.length > 0 && (
        <ul className="attention-list">
          {data.items.map((i) => (
            <li key={i.key} className={i.severity}>
              <div>
                <strong><span className="sev" aria-hidden="true" />{i.title}</strong>
                <div className="small muted" style={{ marginLeft: 16 }}>{i.detail}</div>
              </div>
              <Link to={i.link} className="btn small">Open</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What is held back, and what is built but has not run on a real machine yet: labelled, not pretended. */
export function NotYetAvailable() {
  return (
    <section className="card pad section not-yet" aria-label="Not in this version, and not yet tried for real">
      <h3 style={{ marginTop: 0 }}>Not in this version</h3>
      <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
        <li><strong>Proxmox host patching</strong>: node updates are shown, but not applied; planned, not built yet.</li>
      </ul>
      {/* Items 48 and 49 ran PowerShell scripts, detection by registry value or command, Linux package installs, Ubuntu,
          dnf on AlmaLinux and the installed lists for real on the lab, so they left this list. What remains has run only
          against fakes, fixtures or recorded answers (D-151; every check: docs/verification-log.md). */}
      <h3>Built, not yet tried on a real machine</h3>
      <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
        <li><strong>Proxmox clusters</strong> (several nodes, guests that move between them): only against fakes; the test lab is one node.</li>
        <li><strong>Several domain controllers in one domain</strong> (one at a time, and no automatic rollback): only against fakes.</li>
        <li><strong>Discord</strong> as a channel, and <strong>hosted language models</strong> for reports and log analysis: only against fake answers.</li>
        <li><strong>Ubuntu&apos;s security notices</strong> in the vulnerability watch: only against recorded answers.</li>
        <li><strong>Fedora and RHEL</strong> themselves (dnf ran on AlmaLinux 9) and <strong>Windows Server 2019 and 2022</strong> (the lab ran 2025).</li>
      </ul>
    </section>
  );
}
