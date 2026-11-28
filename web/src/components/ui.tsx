// Small shared UI pieces.
import { useEffect, useState, type ReactNode } from 'react';

/** `wide`: 820 px; `'page'` (item 60d): nearly as wide as the page, for a table that needs the room. */
export function Modal(props: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean | 'page' }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="card modal" role="dialog" aria-modal="true" aria-label={props.title} style={props.wide === 'page' ? { maxWidth: 1400 } : props.wide ? { maxWidth: 820 } : undefined}>
        <header>
          <h2>{props.title}</h2>
          <button className="link" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="body">{props.children}</div>
        {props.footer && <footer>{props.footer}</footer>}
      </div>
    </div>
  );
}

const STATUS: Record<string, { cls: string; label: string }> = {
  ok: { cls: 'ok', label: 'OK' },
  warning: { cls: 'warn', label: 'Warning' },
  untrusted: { cls: 'warn', label: 'Confirm identity' },
  unreachable: { cls: 'bad', label: 'Unreachable' },
  auth_failed: { cls: 'bad', label: 'Sign-in failed' },
  error: { cls: 'bad', label: 'Error' },
  unknown: { cls: '', label: 'Not tested' },
};

export function StatusBadge({ status, title }: { status: string; title?: string | null }) {
  const s = STATUS[status] ?? { cls: '', label: status };
  return (
    <span className={`badge ${s.cls}`} title={title ?? undefined}>
      {s.label}
    </span>
  );
}

export function Badge({ kind = '', children, title }: { kind?: string; children: ReactNode; title?: string }) {
  return (
    <span className={`badge ${kind}`} title={title}>
      {children}
    </span>
  );
}

export function timeAgo(value: string | Date | null | undefined): string {
  if (!value) return 'never';
  const d = typeof value === 'string' ? new Date(value) : value;
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  const future = s < 0;
  const a = Math.abs(s);
  let txt: string;
  if (a < 60) txt = `${a}s`;
  else if (a < 3600) txt = `${Math.round(a / 60)} min`;
  else if (a < 86400) txt = `${Math.round(a / 3600)} h`;
  else txt = `${Math.round(a / 86400)} d`;
  return future ? `in ${txt}` : `${txt} ago`;
}

export function TimeAgo({ value }: { value: string | Date | null | undefined }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  if (!value) return <span className="faint">never</span>;
  const d = typeof value === 'string' ? new Date(value) : value;
  return <span className="time" title={d.toLocaleString()}>{timeAgo(d)}</span>;
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '–';
  const d = typeof value === 'string' ? new Date(value) : value;
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Copies text. The Clipboard API exists only on HTTPS or localhost; a homelab
 * reached over plain HTTP on the LAN falls back to a hidden textarea.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  return (
    <button
      className="small"
      type="button"
      onClick={() => {
        void copyText(text).then((ok) => {
          setState(ok ? 'done' : 'failed');
          setTimeout(() => setState('idle'), 2000);
        });
      }}
    >
      {state === 'done' ? 'Copied' : state === 'failed' ? 'Select and copy by hand' : label}
    </button>
  );
}

export interface CheckLine {
  name: string;
  ok: boolean;
  detail: string;
  warning?: boolean;
  /** What to change, and where (item 20). Shown under a failed or warning line. */
  fix?: string;
}

/** Checks with a mark that is never colour alone (✓, !, ✕ plus a hidden word for screen readers). */
export function CheckList({ checks }: { checks: CheckLine[] }) {
  if (!checks.length) return null;
  return (
    <table className="small checklist">
      <tbody>
        {checks.map((c, i) => (
          <tr key={i} className={c.ok ? '' : c.warning ? 'is-warn' : 'is-bad'}>
            <td style={{ width: 26 }}>
              {c.ok ? <span style={{ color: 'var(--ok)' }}>✓</span> : c.warning ? <span style={{ color: 'var(--warn)' }}>!</span> : <span style={{ color: 'var(--bad)' }}>✕</span>}
              <span className="sr-only">{c.ok ? 'passed' : c.warning ? 'warning' : 'failed'}</span>
            </td>
            <td className="nowrap" style={{ fontWeight: 550 }}>{c.name}</td>
            <td>
              {c.detail}
              {!c.ok && c.fix && <div className="fix"><strong>Change:</strong> {c.fix}</div>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ErrorNote({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return <div className="alert bad">{error}</div>;
}
