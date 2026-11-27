// Item 50: Settings, Certificates. Every TLS certificate the app watches: each Proxmox node's API, the
// backup server, the app's own certificate file, and the addresses the owner adds here as host and
// port. Nothing is looked for on the network; for an address the check is a TLS handshake that reads
// the certificate and sends nothing else. The owner sets how many days before expiry it warns.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, formatDate } from './ui';
import { BRAND } from '../brand';

interface CertificateInfo { subject: string | null; issuer: string; names: string[]; notBefore: string; notAfter: string; fingerprint256: string; selfSigned: boolean }
type Stage = 'ok' | 'expiring' | 'expired' | 'unknown';
interface Certificate {
  key: string; source: 'proxmox' | 'backup' | 'self' | 'manual'; sourceLabel: string; name: string; host: string | null; port: number | null;
  targetId: string | null; manualId: string | null;
  checkedAt: string | null; ok: boolean | null; error: string | null; failingSince: string | null;
  cert: CertificateInfo | null; certAt: string | null; daysLeft: number | null; stage: Stage; notYetValid: boolean;
}
interface Overview { warnDays: number; intervalHours: number; checkedAt: string | null; certificates: Certificate[]; manual: Array<{ id: string; host: string; port: number; label: string }> }

const days = (n: number) => (n <= 0 ? 'less than a day' : `${n} ${n === 1 ? 'day' : 'days'}`);

function DaysBadge({ c }: { c: Certificate }) {
  if (c.stage === 'expired') return <Badge kind="bad">{!c.daysLeft ? 'expired today' : `expired ${-c.daysLeft} ${c.daysLeft === -1 ? 'day' : 'days'} ago`}</Badge>;
  if (c.stage === 'unknown') return <Badge>{c.checkedAt ? 'not read' : 'not checked yet'}</Badge>;
  return <Badge kind={c.stage === 'expiring' ? 'warn' : 'ok'}>{days(c.daysLeft ?? 0)} left</Badge>;
}

export function CertificateSettings() {
  const o = useApi<Overview>('/api/v1/certificates');
  const [warnDays, setWarnDays] = useState('21');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [label, setLabel] = useState('');
  const save = useAction();
  const act = useAction();
  const add = useAction();
  useEffect(() => {
    if (o.data) setWarnDays(String(o.data.warnDays));
  }, [o.data?.warnDays]);
  if (!o.data) return <ErrorNote error={o.error} />;
  const d = o.data;

  const saveDays = async () => {
    if (await save.run(() => api.put('/api/v1/certificates/settings', { warnDays: Number(warnDays) }))) o.reload();
  };
  const checkNow = async () => {
    if (await act.run(() => api.post('/api/v1/certificates/check', {}))) o.reload();
  };
  const addOne = async () => {
    const body = { host: host.trim(), port: Number(port), ...(label.trim() ? { label: label.trim() } : {}) };
    if (await add.run(() => api.post('/api/v1/certificates/manual', body))) {
      setHost(''); setPort('443'); setLabel('');
      o.reload();
    }
  };
  const remove = async (c: Certificate) => {
    if (!c.manualId || !confirm(`Stop watching ${c.host}:${c.port}?`)) return;
    if (await act.run(() => api.del(`/api/v1/certificates/manual/${c.manualId}`))) o.reload();
  };
  const close = d.certificates.filter((c) => c.stage === 'expiring' || c.stage === 'expired').length;

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Certificates</h2>
      <p className="small muted">
        Watches the TLS certificates of what {BRAND.shortName} already talks to: each Proxmox node's API, the backup server of Settings, Backups,
        and its own certificate (read from its file), and of the addresses you add below. Nothing is looked for on the network: no scan, no
        range. For an address, the check is a TLS handshake that reads the certificate and closes; nothing else is sent. Every {d.intervalHours} hours
        and on Check now; a check that fails keeps the certificate read before, with its date.
      </p>

      <div className="field" style={{ marginBottom: 0 }}>
        <label htmlFor="cert-days">Warn when fewer days than this remain</label>
        <div className="row" style={{ gap: 8 }}>
          <input id="cert-days" value={warnDays} inputMode="numeric" onChange={(e) => setWarnDays(e.target.value)} style={{ width: 90 }} />
          <button onClick={saveDays} disabled={save.busy || Number(warnDays) === d.warnDays}>Save</button>
        </div>
      </div>
      <p className="small faint" style={{ marginTop: 4 }}>1 to 365, 21 by default. A certificate inside that time is a line on the overview, a reason on the Status page and one notification by mail, ntfy or Discord; an expired one is told once more.</p>
      <ErrorNote error={save.error} />

      <div className="row between" style={{ marginTop: 14 }}>
        <p className="small" style={{ margin: 0 }} aria-live="polite">
          {d.certificates.length === 0 ? 'Nothing to watch yet.'
            : `${d.certificates.length} ${d.certificates.length === 1 ? 'certificate' : 'certificates'}${close ? `, ${close} inside ${d.warnDays} days or expired` : `, none inside ${d.warnDays} days`}.`}
          {d.checkedAt && <span className="muted"> Last checked {formatDate(d.checkedAt)}.</span>}
        </p>
        <button className="primary" onClick={checkNow} disabled={act.busy || d.certificates.length === 0}>{act.busy ? 'Checking…' : 'Check now'}</button>
      </div>
      <ErrorNote error={act.error} />

      {d.certificates.length === 0 && (
        <p className="small muted">A Proxmox node under Machines, the backup server of Settings, Backups and an address added below appear here; so does this app's own certificate when it serves https.</p>
      )}
      <ul className="cert-list">
        {d.certificates.map((c) => (
          <li key={c.key}>
            <div className="cert-head">
              <div><strong>{c.name}</strong> {c.sourceLabel !== c.name && <span className="small muted">{c.sourceLabel}{c.manualId && c.source !== 'manual' ? ', also added by you' : ''}</span>}</div>
              <DaysBadge c={c} />
            </div>
            {/* Item 60f: the expiry, the names and the issuer first; the technical detail folded away until asked for. */}
            {c.cert && (
              <dl className="kv small" style={{ marginTop: 6 }}>
                <dt>Expires</dt><dd>{formatDate(c.cert.notAfter)}{c.notYetValid && <> · <Badge kind="warn">not valid before {formatDate(c.cert.notBefore)}</Badge></>}</dd>
                <dt>Names</dt><dd className="wrap-any">{c.cert.names.length ? c.cert.names.join(', ') : c.cert.subject ?? '–'}</dd>
                <dt>Issuer</dt><dd className="wrap-any">{c.cert.selfSigned ? 'itself (self-signed)' : c.cert.issuer}</dd>
              </dl>
            )}
            <details className="cert-more small">
              <summary>Technical details</summary>
              <dl className="kv" style={{ marginTop: 6 }}>
                <dt>Read from</dt><dd className="mono wrap-any">{c.host ? `${c.host}:${c.port}` : 'its certificate file, read without a connection'}</dd>
                {c.cert && (
                  <>
                    <dt>Issuer</dt><dd className="wrap-any">{c.cert.issuer}</dd>
                    <dt>Self-signed</dt><dd>{c.cert.selfSigned ? 'yes' : 'no'}</dd>
                    <dt>Valid from</dt><dd>{formatDate(c.cert.notBefore)}</dd>
                    <dt>SHA-256 fingerprint</dt><dd className="mono wrap-any">{c.cert.fingerprint256}</dd>
                    <dt>Read</dt><dd>{formatDate(c.certAt)}</dd>
                  </>
                )}
              </dl>
            </details>
            <div className="small" style={{ marginTop: 6 }}>
              <span className="muted">Last checked {c.checkedAt ? formatDate(c.checkedAt) : 'not yet'}</span>
              {c.manualId && <> <button className="small danger" onClick={() => remove(c)} disabled={act.busy}>Remove</button></>}
            </div>
            {c.ok === false && (
              <div className="alert bad small wrap-any" style={{ marginTop: 6, marginBottom: 0 }}>
                The last check failed{c.failingSince ? ` (failing since ${formatDate(c.failingSince)})` : ''}: {c.error}{c.cert ? ' The certificate shown was read before.' : ''}
              </div>
            )}
          </li>
        ))}
      </ul>

      <h3>Add an address</h3>
      <p className="small muted">
        One host name or IP address and its port, for example a NAS's web interface or a reverse proxy. Only what you type is checked: never a
        range, a subnet or anything found on the network.
      </p>
      <ErrorNote error={add.error} />
      <div className="form-grid">
        <div className="field"><label htmlFor="cert-host">Host name or IP address</label><input id="cert-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="nas.lan or 192.168.1.20" /></div>
        <div className="field"><label htmlFor="cert-port">Port</label><input id="cert-port" value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} /></div>
        <div className="field"><label htmlFor="cert-label">Name (optional)</label><input id="cert-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="NAS" /></div>
      </div>
      <button onClick={addOne} disabled={add.busy || !host.trim()}>{add.busy ? 'Adding and checking…' : 'Add and check'}</button>
    </div>
  );
}
