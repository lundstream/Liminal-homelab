// Item 53: one search from any page (press / or Ctrl+K). Pages and settings are matched here; machines,
// containers, packages, CVEs, jobs, scripts, schedules and rings by the server (GET /api/v1/search). The
// keyboard alone is enough: type, arrows to move, Enter to open, Escape to close.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { SETTINGS_TABS } from '../pages/Settings';

interface Hit { group: string; title: string; detail: string | null; link: string }
interface NavGroupLike { label: string; items: Array<{ to: string; label: string }> }

/** Words a person may type for a page or a setting that its name does not contain. */
const KEYWORDS: Record<string, string> = {
  '/': 'home start verdict attention activity',
  '/status': 'health state why wall',
  '/machines': 'targets add machine connection credentials keys ssh proxmox node docker host windows linux',
  '/installed': 'inventory software packages programs versions',
  '/findings': 'vulnerabilities cve security trivy scan',
  '/portals': 'links admin bookmarks',
  '/jobs': 'history runs patches rollbacks log',
  '/schedules': 'scripts library cron installs software timer',
  '/rings': 'maintenance window delay deadline approval policy',
  '/wall': 'tv screen kiosk',
  '/machines?tab=credentials': 'ssh key token secret',
  '/machines?tab=trust': 'host key fingerprint certificate identity',
  notifications: 'mail smtp ntfy discord alerts weekly report',
  patching: 'retention snapshot backup storage unreachable timezone',
  llm: 'ai ollama model openai anthropic tokens',
  backups: 'proxmox backup server pbs',
  certificates: 'tls expiry ssl',
  modules: 'extensions vulnerability watch log analysis reports outside services software',
  self: 'version update own scan trivy',
  account: 'password user zones segmentation sign in',
  audit: 'log changes who',
};

function staticHits(groups: NavGroupLike[]): Hit[] {
  const out: Hit[] = [];
  for (const g of groups) for (const i of g.items) out.push({ group: 'Pages', title: i.label, detail: g.label === i.label ? null : g.label, link: i.to });
  out.push({ group: 'Pages', title: 'Wall view', detail: 'Status in large type, full screen', link: '/wall' });
  out.push({ group: 'Pages', title: 'Credentials', detail: 'Machines', link: '/machines?tab=credentials' });
  out.push({ group: 'Pages', title: 'Trusted identities', detail: 'Machines', link: '/machines?tab=trust' });
  for (const [tab, label] of SETTINGS_TABS) out.push({ group: 'Settings', title: label, detail: 'Settings', link: `/settings#${tab}` });
  return out;
}

function matches(h: Hit, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const key = h.link.startsWith('/settings#') ? h.link.slice(10) : h.link;
  const hay = `${h.title} ${h.detail ?? ''} ${KEYWORDS[key] ?? ''}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function SearchDialog({ groups, onClose, onGo }: { groups: NavGroupLike[]; onClose: () => void; onGo: (link: string) => void }) {
  const [q, setQ] = useState('');
  const [server, setServer] = useState<{ q: string; hits: Hit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const all = useMemo(() => staticHits(groups), [groups]);

  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setServer(null);
      return;
    }
    let gone = false;
    const t = setTimeout(() => {
      api.get<{ q: string; hits: Hit[] }>(`/api/v1/search?q=${encodeURIComponent(term.slice(0, 100))}`)
        .then((r) => { if (!gone) { setServer(r); setError(null); } })
        .catch((e: Error) => { if (!gone) setError(e.message); });
    }, 150);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [q]);

  const term = q.trim();
  const hits: Hit[] = term ? [...all.filter((h) => matches(h, term)).slice(0, 8), ...(server?.q === term.slice(0, 100) ? server.hits : [])] : all.filter((h) => h.group === 'Pages');
  const selected = Math.min(sel, Math.max(0, hits.length - 1));

  useEffect(() => {
    setSel(0);
  }, [q]);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel(Math.min(selected + 1, hits.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel(Math.max(selected - 1, 0));
    } else if (e.key === 'Enter' && hits[selected]) {
      e.preventDefault();
      go(hits[selected]);
    }
  };
  const go = (h: Hit) => {
    if (h.link === '/wall') {
      onClose();
      window.location.assign('/wall');
      return;
    }
    onGo(h.link);
  };

  let last = '';
  return (
    <div className="modal-backdrop search-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card modal search" role="dialog" aria-modal="true" aria-label="Search" onKeyDown={onKey}>
        <div className="search-field">
          <label htmlFor="search-q" className="sr-only">Search</label>
          <input
            id="search-q" ref={input} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck={false}
            placeholder="A machine, package, CVE, job, script or page"
            role="combobox" aria-expanded="true" aria-controls="search-results" aria-activedescendant={hits[selected] ? `search-hit-${selected}` : undefined}
          />
          <button className="link" onClick={onClose} aria-label="Close search">Esc</button>
        </div>
        {error && <div className="alert bad small">The search failed: {error}. The pages and settings below still work.</div>}
        <ul id="search-results" className="search-results" role="listbox" ref={list} aria-label="Results">
          {hits.map((h, i) => {
            const head = h.group !== last ? h.group : null;
            last = h.group;
            return (
              <li key={`${h.group}:${h.link}:${h.title}`} role="presentation">
                {head && <div className="search-group" aria-hidden="true">{head}</div>}
                <div
                  id={`search-hit-${i}`} data-i={i} role="option" aria-selected={i === selected}
                  className={`search-hit${i === selected ? ' selected' : ''}`}
                  onMouseMove={() => setSel(i)} onClick={() => go(h)}
                >
                  <span className="search-title">{h.title}</span>
                  {h.detail && <span className="search-detail">{h.detail}</span>}
                </div>
              </li>
            );
          })}
          {term && !hits.length && (
            <li className="search-none" role="presentation">
              {server?.q === term.slice(0, 100) ? `Nothing named like "${term}". A CVE needs at least its first digits (CVE-2026-1); a job is found by its machine or the start of its id.` : 'Looking…'}
            </li>
          )}
        </ul>
        <div className="search-help small muted">↑ ↓ to move, Enter to open, Esc to close</div>
      </div>
    </div>
  );
}
