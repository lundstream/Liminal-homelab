// Item 49: what is installed where. Search a program or package across every machine (where, which
// version), the names whose machines differ, and what changed outside the app between collections.
// From a package to its pending update on that machine and the CVEs that update fixes (item 47).
// Everything comes from the state collection, read only; nothing is installed on the machines.
import { Fragment, useEffect, useState } from 'react';
import { useApi } from '../hooks';
import { Badge, ErrorNote, Modal, TimeAgo, formatDate } from '../components/ui';
import type { PageProps } from '../components/Shell';
import { Link, navigate, useLocation } from '../router';

type Source = 'dpkg' | 'rpm' | 'registry';
interface Fixes { cves: string[]; kev: string[]; source: string; fetchedAt: string }
interface Pending { id: string; newVersion: string; security: boolean; severity: string | null; held: boolean; fixes: Fixes | null }
interface Entry {
  targetId: string; targetName: string; kind: string; version: string; arch: string; source: string | null; publisher: string | null;
  installedOn: string | null; firstSeenAt: string; pending: Pending | null;
}
interface Group { name: string; machines: number; versions: Array<{ version: string; machines: string[] }>; differs: boolean; entries: Entry[] }
interface Machine {
  targetId: string; name: string; kind: string; source: Source | null; count: number; collectedAt: string | null; previousAt: string | null; baselineAt: string | null;
  attemptedAt: string | null; truncated: boolean; error: string | null; lastChanges: number; lastOutside: number; outsideWeek: number; none: string | null;
}
interface Overview {
  machines: Machine[];
  totals: { machines: number; entries: number; names: number; lastOutsideMachines: number; outsideWeek: number };
  sources: Record<Source, string>;
}
interface Change {
  id: number; targetId: string; targetName: string; name: string; arch: string; change: 'added' | 'removed' | 'changed';
  fromVersion: string | null; toVersion: string | null; seenAt: string; sinceAt: string; byApp: boolean; jobId: string | null; why: string | null;
}

type View = 'search' | 'differ' | 'outside' | 'machines';
const VIEWS: Array<[View, string]> = [['search', 'Search'], ['differ', 'Versions that differ'], ['outside', 'Changed outside the app'], ['machines', 'Machines']];
const SOURCE_WORD: Record<Source, string> = { dpkg: 'dpkg', rpm: 'rpm', registry: 'Windows registry' };

/** Puts the page's state in the address, so a link or the back button finds it again. */
function setQuery(changes: Record<string, string | null>) {
  const q = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(changes)) {
    if (v) q.set(k, v);
    else q.delete(k);
  }
  const s = q.toString();
  navigate(`/installed${s ? `?${s}` : ''}`, { replace: true });
}

export function InstalledPage(_props: PageProps) {
  const { query } = useLocation();
  const view = (VIEWS.some(([v]) => v === query.get('view')) ? query.get('view') : 'search') as View;
  const name = query.get('name');
  const ov = useApi<Overview>('/api/v1/installed');
  const t = ov.data?.totals;
  return (
    <>
      <h1>Installed software</h1>
      <p className="muted small" style={{ marginTop: 0 }}>
        The packages and programs on each machine, read with the state collection over the connection it already uses: read only, no agent,
        nothing installed. Linux from dpkg or rpm; Windows from the uninstall entries in the registry. What winget reports is not shown: it would
        contact winget&apos;s sources on the internet from the machine.
      </p>
      <ErrorNote error={ov.error} />
      {t && t.machines === 0 && <div className="alert info small">No machine has been read yet. Each Linux and Windows machine you add under Machines is read with its first state collection (within the hour, or <b>Collect now</b> on its page).</div>}
      {t && (
        <div className="card pad section row" style={{ gap: 18 }}>
          <span><strong>{t.machines}</strong> machine{t.machines === 1 ? '' : 's'} read</span>
          <span><strong>{t.entries}</strong> packages and programs</span>
          <span><strong>{t.names}</strong> names</span>
          {t.lastOutsideMachines > 0
            ? <Badge kind="warn">changed outside the app at the last collection: {t.lastOutsideMachines} machine{t.lastOutsideMachines === 1 ? '' : 's'}</Badge>
            : <span className="muted">no change outside the app at any machine&apos;s last collection</span>}
          <span className="muted">{t.outsideWeek} change{t.outsideWeek === 1 ? '' : 's'} outside the app in 7 days</span>
        </div>
      )}
      <div className="tabs" role="tablist" aria-label="Installed">
        {VIEWS.map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'active' : ''} onClick={() => setQuery({ view: v === 'search' ? null : v })}>{label}</button>
        ))}
      </div>
      {view === 'search' && <SearchView />}
      {view === 'differ' && <DifferView />}
      {view === 'outside' && <OutsideView machines={ov.data?.machines ?? []} />}
      {view === 'machines' && ov.data && <MachinesView data={ov.data} />}
      {name && <PackageDetail name={name} onClose={() => setQuery({ name: null })} />}
    </>
  );
}

/** A name that opens the package's detail. */
function NameLink({ name }: { name: string }) {
  // Buttons do not wrap by default; a long program name must, or a phone scrolls the table sideways.
  return <button className="link wrap-anywhere" style={{ fontWeight: 550, textAlign: 'left', whiteSpace: 'normal' }} onClick={() => setQuery({ name })}>{name}</button>;
}

/** The pending update of a package on one machine, and what it fixes, in one line. */
function PendingLine({ p, target }: { p: Pending; target?: string }) {
  return (
    <span className="small wrap-anywhere">
      {target && <>{target}: </>}
      <span className="mono">{p.newVersion}</span>
      {p.security && <> <Badge kind="warn">{p.severity || 'security'}</Badge></>}
      {p.held && <> <Badge kind="bad" title="This version was rolled back and is held back until you release it">held back</Badge></>}
      {p.fixes && p.fixes.cves.length > 0 && (
        <span className="faint" title={`${p.fixes.source}, fetched ${formatDate(p.fixes.fetchedAt)}`}>
          {' '}fixes {p.fixes.cves.length === 1 ? p.fixes.cves[0] : `${p.fixes.cves.length} CVEs`}
          {p.fixes.kev.length > 0 && <>, <span style={{ color: 'var(--bad)' }}>{p.fixes.kev.length} known exploited</span></>}
        </span>
      )}
    </span>
  );
}

/** Versions side by side: each version and the machines that have it. */
function Versions({ g }: { g: Group }) {
  return (
    <div className="stack" style={{ gap: 4 }}>
      {g.versions.map((v) => (
        <div key={v.version} className="small wrap-anywhere"><span className="mono">{v.version || '(no version)'}</span> <span className="muted">on {v.machines.join(', ')}</span></div>
      ))}
    </div>
  );
}

function GroupTable({ groups, empty }: { groups: Group[]; empty: string }) {
  return (
    <div className="card table-wrap">
      <table className="small">
        <thead><tr><th>Name</th><th>Versions, and where</th><th>Pending update</th></tr></thead>
        <tbody>
          {groups.map((g) => {
            const waiting = g.entries.filter((e) => e.pending);
            return (
              <tr key={g.name}>
                <td>
                  <NameLink name={g.name} />
                  <div className="faint">{g.machines} machine{g.machines === 1 ? '' : 's'}{g.differs ? '' : g.machines > 1 ? ', all the same version' : ''}</div>
                  {g.differs && <Badge kind="info">versions differ</Badge>}
                </td>
                <td><Versions g={g} /></td>
                <td>{waiting.length ? <div className="stack" style={{ gap: 4 }}>{waiting.map((e) => <PendingLine key={e.targetId + e.arch} p={e.pending!} target={e.targetName} />)}</div> : <span className="faint">none</span>}</td>
              </tr>
            );
          })}
          {!groups.length && <tr><td colSpan={3} className="empty">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** A text box whose value reaches the address (and so the request) a moment after typing stops. */
function useTyped(key: string): [string, (v: string) => void, string] {
  const { query } = useLocation();
  const committed = query.get(key) ?? '';
  const [text, setText] = useState(committed);
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (text.trim() !== committed) setQuery({ [key]: text.trim() || null });
    }, 300);
    return () => window.clearTimeout(id);
  }, [text, committed, key]);
  return [text, setText, committed];
}

function SearchView() {
  const [text, setText, q] = useTyped('q');
  const res = useApi<{ groups: Group[]; more: number }>(q ? `/api/v1/installed/search?q=${encodeURIComponent(q)}` : null);
  return (
    <>
      <div className="field section" style={{ maxWidth: 460 }}>
        <label htmlFor="installed-q">Program or package</label>
        <input id="installed-q" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="openssl, nginx, Firefox, 7-Zip" autoComplete="off" />
        <div className="hint">Part of a name is enough; case does not matter.</div>
      </div>
      <ErrorNote error={res.error} />
      {q && res.data && (
        <>
          <GroupTable groups={res.data.groups} empty={`Nothing named like "${q}" on any machine that has been read.`} />
          {res.data.more > 0 && <p className="small muted">{res.data.more} more names match; type more of the name to narrow it.</p>}
        </>
      )}
    </>
  );
}

function DifferView() {
  const [text, setText, q] = useTyped('dq');
  const res = useApi<{ groups: Group[]; total: number }>(`/api/v1/installed/differ${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  return (
    <>
      <p className="small muted" style={{ marginTop: 0 }}>
        Names installed on more than one machine whose machines do not all have the same version, the most varied first. A pending update
        is the usual reason a machine is behind; an older version without one may come from another source.
      </p>
      <div className="field section" style={{ maxWidth: 460 }}>
        <label htmlFor="differ-q">Only names containing</label>
        <input id="differ-q" type="search" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
      </div>
      <ErrorNote error={res.error} />
      {res.data && (
        <>
          <GroupTable groups={res.data.groups} empty="Every name installed on more than one machine has the same version everywhere." />
          {res.data.total > res.data.groups.length && <p className="small muted">The first {res.data.groups.length} of {res.data.total}.</p>}
        </>
      )}
    </>
  );
}

function ChangeWords({ c }: { c: Change }) {
  if (c.change === 'added') return <span>added <span className="mono">{c.toVersion}</span></span>;
  if (c.change === 'removed') return <span>removed <span className="mono">{c.fromVersion}</span></span>;
  return <span><span className="mono">{c.fromVersion}</span> → <span className="mono">{c.toVersion}</span></span>;
}

function ByWhom({ c }: { c: Change }) {
  if (!c.byApp) return <Badge kind="warn">outside the app</Badge>;
  return <span className="small">the app: {c.why}{c.jobId && <> (<Link to={`/jobs/${c.jobId}`}>job</Link>)</>}</span>;
}

export function ChangeTable({ changes, showMachine = true, empty }: { changes: Change[]; showMachine?: boolean; empty: string }) {
  return (
    <div className="card table-wrap">
      <table className="small">
        <thead><tr><th>Seen</th>{showMachine && <th>Machine</th>}<th>Name</th><th>Change</th><th>By</th></tr></thead>
        <tbody>
          {changes.map((c) => (
            <tr key={c.id}>
              <td className="nowrap" title={`Between the collections of ${formatDate(c.sinceAt)} and ${formatDate(c.seenAt)}`}><TimeAgo value={c.seenAt} /></td>
              {showMachine && <td><Link to={`/machines/${c.targetId}`}>{c.targetName}</Link></td>}
              <td><NameLink name={c.name} />{c.arch && <span className="faint"> {c.arch}</span>}</td>
              <td className="wrap-anywhere"><ChangeWords c={c} /></td>
              <td><ByWhom c={c} /></td>
            </tr>
          ))}
          {!changes.length && <tr><td colSpan={showMachine ? 5 : 4} className="empty">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

const RANGES: Array<[string, string]> = [['last', 'Last collection'], ['7', '7 days'], ['30', '30 days'], ['400', 'All kept']];

function OutsideView({ machines }: { machines: Machine[] }) {
  const { query } = useLocation();
  const range = RANGES.some(([r]) => r === query.get('range')) ? query.get('range')! : '7';
  const all = query.get('all') === '1';
  const params = new URLSearchParams();
  if (!all) params.set('outside', 'true');
  if (range === 'last') params.set('last', 'true');
  else params.set('days', range);
  const res = useApi<{ changes: Change[]; total: number }>(`/api/v1/installed/changes?${params}`);
  const changed = machines.filter((m) => m.lastOutside > 0);
  return (
    <>
      <p className="small muted" style={{ marginTop: 0 }}>
        What changed between two collections that no job of the app explains: a program installed by hand, an update that installed itself,
        unattended-upgrades. A change counts as the app&apos;s when a patch, a software install or removal, or a rollback of the app ran on that
        machine in between and touched that package.
      </p>
      <div className="section small">
        {changed.length
          ? <>Changed outside the app at its last collection: {changed.map((m, i) => <span key={m.targetId}>{i > 0 && ', '}<strong>{m.name}</strong> ({m.lastOutside})</span>)}.</>
          : <span className="muted">At each machine&apos;s last collection, nothing changed outside the app.</span>}
      </div>
      <div className="row section">
        <div className="tabs" style={{ marginBottom: 0, borderBottom: 0 }} aria-label="Time">
          {RANGES.map(([r, label]) => (
            <button key={r} className={range === r ? 'active' : ''} aria-pressed={range === r} onClick={() => setQuery({ range: r === '7' ? null : r })}>{label}</button>
          ))}
        </div>
        <label className="check" style={{ margin: 0 }}>
          <input type="checkbox" checked={all} onChange={(e) => setQuery({ all: e.target.checked ? '1' : null })} style={{ width: 'auto' }} />
          Also the app&apos;s own changes
        </label>
      </div>
      <ErrorNote error={res.error} />
      {res.data && (
        <>
          <ChangeTable changes={res.data.changes} empty={range === 'last' ? "Nothing changed at any machine's last collection." : 'Nothing changed in this time.'} />
          {res.data.total > res.data.changes.length && <p className="small muted">The newest {res.data.changes.length} of {res.data.total}.</p>}
        </>
      )}
    </>
  );
}

function MachinesView({ data }: { data: Overview }) {
  const [open, setOpen] = useState<Machine | null>(null);
  return (
    <>
      <div className="card table-wrap section">
        <table className="small">
          <thead><tr><th>Machine</th><th>Read from</th><th>Entries</th><th>Read</th><th>Last collection</th><th>Outside, 7 days</th></tr></thead>
          <tbody>
            {data.machines.map((m) => (
              <tr key={m.targetId}>
                <td>{m.source ? <button className="link" style={{ fontWeight: 550 }} onClick={() => setOpen(m)}>{m.name}</button> : <span style={{ fontWeight: 550 }}>{m.name}</span>}</td>
                <td>{m.source ? SOURCE_WORD[m.source] : <span className="faint wrap-anywhere">{m.none}</span>}</td>
                <td>{m.source ? m.count : ''}{m.truncated && <> <Badge kind="warn" title="The list was cut at its limit or the output stopped; nothing missing from it is taken as removed">incomplete</Badge></>}</td>
                <td className="nowrap">
                  {m.collectedAt ? <TimeAgo value={m.collectedAt} /> : ''}
                  {m.error && <div><Badge kind="bad" title={m.error}>last read failed</Badge></div>}
                </td>
                <td>{m.source ? (m.lastChanges ? <>{m.lastChanges} change{m.lastChanges === 1 ? '' : 's'}{m.lastOutside ? <>, <span style={{ color: 'var(--warn)' }}>{m.lastOutside} outside the app</span></> : ', all by the app'}</> : <span className="faint">no change</span>) : ''}</td>
                <td>{m.source ? m.outsideWeek : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="kv small">
        {(Object.keys(data.sources) as Source[]).map((s) => (<Fragment key={s}><dt>{SOURCE_WORD[s]}</dt><dd>{data.sources[s]}</dd></Fragment>))}
      </dl>
      <p className="small muted">The first list of a machine is its starting point: what was in it counts as there before, not as a change.</p>
      {open && <MachineList m={open} onClose={() => setOpen(null)} />}
    </>
  );
}

interface MachinePackages {
  target: { id: string; name: string; kind: string };
  scan: { source: Source; collectedAt: string; count: number; truncated: boolean; error: string | null; baselineAt: string } | null;
  packages: Array<{ name: string; version: string; arch: string; source: string | null; publisher: string | null; installedOn: string | null; firstSeenAt: string; pending: Pending | null }>;
}

function MachineList({ m, onClose }: { m: Machine; onClose: () => void }) {
  const [filter, setFilter] = useState('');
  const d = useApi<MachinePackages>(`/api/v1/targets/${m.targetId}/installed`);
  const changes = useApi<{ changes: Change[] }>(`/api/v1/installed/changes?targetId=${m.targetId}&limit=50`);
  const list = (d.data?.packages ?? []).filter((p) => !filter || p.name.toLowerCase().includes(filter.toLowerCase()));
  const windows = m.kind === 'windows';
  return (
    <Modal title={`Installed on ${m.name}`} onClose={onClose} wide>
      <ErrorNote error={d.error} />
      {d.data?.scan && (
        <p className="small muted" style={{ marginTop: 0 }}>
          {d.data.scan.count} entries from {SOURCE_WORD[d.data.scan.source]}, read <TimeAgo value={d.data.scan.collectedAt} />; first read {formatDate(d.data.scan.baselineAt)}.
        </p>
      )}
      <div className="field" style={{ maxWidth: 360 }}>
        <label htmlFor="machine-filter">Only names containing</label>
        <input id="machine-filter" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} autoComplete="off" />
      </div>
      <div className="table-wrap section">
        <table className="small">
          <thead><tr><th>Name</th><th>Version</th><th>{windows ? 'Publisher' : 'Arch'}</th><th>{windows ? 'Installed' : 'Pending update'}</th></tr></thead>
          <tbody>
            {list.slice(0, 500).map((p) => (
              <tr key={`${p.name}|${p.arch}|${p.version}`}>
                <td><NameLink name={p.name} />{p.source && <div className="faint">source {p.source}</div>}</td>
                <td className="mono wrap-anywhere">{p.version}</td>
                {windows ? <td className="wrap-anywhere">{p.publisher ?? ''}{p.arch ? <span className="faint"> ({p.arch})</span> : null}</td> : <td style={{ whiteSpace: 'nowrap' }}>{p.arch}</td>}
                <td>{windows ? (p.installedOn ?? '') : p.pending ? <PendingLine p={p.pending} /> : <span className="faint">none</span>}</td>
              </tr>
            ))}
            {d.data && !list.length && <tr><td colSpan={4} className="empty">Nothing matches.</td></tr>}
          </tbody>
        </table>
        {list.length > 500 && <p className="small muted">The first 500 of {list.length}; filter to see the rest.</p>}
      </div>
      <h2>Changes</h2>
      <ChangeTable changes={changes.data?.changes ?? []} showMachine={false} empty="No change since the first collection." />
    </Modal>
  );
}

interface Detail { name: string; group: Group | null; missing: Array<{ targetId: string; targetName: string }>; changes: Change[] }

function PackageDetail({ name, onClose }: { name: string; onClose: () => void }) {
  const d = useApi<Detail>(`/api/v1/installed/package?name=${encodeURIComponent(name)}`);
  const g = d.data?.group;
  const windows = g?.entries.some((e) => e.kind === 'windows');
  return (
    <Modal title={name} onClose={onClose} wide>
      <ErrorNote error={d.error} />
      {d.data && !g && <p className="muted">Not installed on any machine now.</p>}
      {g && (
        <>
          <p className="small" style={{ marginTop: 0 }}>
            On {g.machines} machine{g.machines === 1 ? '' : 's'}{g.versions.length > 1 ? ` in ${g.versions.length} versions` : g.machines > 1 ? ', the same version everywhere' : ''}.
            {d.data!.missing.length > 0 && <> Not on: {d.data!.missing.map((m) => m.targetName).join(', ')}.</>}
          </p>
          <div className="table-wrap section">
            <table className="small">
              <thead><tr><th>Machine</th><th>Version</th><th>{windows ? 'Publisher' : 'Arch'}</th><th>Pending update</th></tr></thead>
              <tbody>
                {g.entries.map((e) => (
                  <tr key={`${e.targetId}|${e.arch}|${e.version}`}>
                    {/* Found on the lab at 390 px: a narrow Arch column broke "amd64" and the source package mid-word. */}
                    <td><Link to={`/machines/${e.targetId}`}>{e.targetName}</Link>{e.source && <div className="faint wrap-anywhere">source {e.source}</div>}</td>
                    <td className="mono wrap-anywhere">{e.version}</td>
                    {e.kind === 'windows' ? <td className="wrap-anywhere">{`${e.publisher ?? ''} (${e.arch})`}</td> : <td style={{ whiteSpace: 'nowrap' }}>{e.arch}</td>}
                    <td>
                      {e.pending ? <PendingLine p={e.pending} /> : <span className="faint">{e.kind === 'windows' ? 'Windows updates are KB numbers, not programs' : 'none'}</span>}
                      {e.pending?.fixes && e.pending.fixes.cves.length > 0 && (
                        <div className="small wrap-anywhere" style={{ marginTop: 4 }}>
                          {e.pending.fixes.kev.length > 0 && <div><Badge kind="bad" title="In CISA's catalogue of known exploited vulnerabilities">known exploited</Badge> <span style={{ color: 'var(--bad)' }}>{e.pending.fixes.kev.join(', ')}</span></div>}
                          <div className="faint">{e.pending.fixes.cves.slice(0, 12).join(', ')}{e.pending.fixes.cves.length > 12 ? ` and ${e.pending.fixes.cves.length - 12} more` : ''}</div>
                          <div className="faint">Source: {e.pending.fixes.source}, fetched {formatDate(e.pending.fixes.fetchedAt)}</div>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {g.entries.some((e) => e.pending) && <p className="small muted">Updates without a CVE here are not known to be safe: no source named one for them. All pending updates of a machine are under <Link to="/targets">Targets</Link>, and the CVEs on <Link to="/findings">Findings</Link>.</p>}
        </>
      )}
      <h2>Changes</h2>
      <ChangeTable changes={d.data?.changes ?? []} empty="No change of this name since the first collection." />
    </Modal>
  );
}
