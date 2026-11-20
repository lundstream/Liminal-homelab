// Matches a target (added by address) to the Proxmox guest it runs in, so the
// UI can show one tree: node, guest, containers. Pure functions; unit tested.
import net from 'node:net';

export interface GuestCandidate {
  id: string;
  name: string;
  hostname: string | null;
  ips: string[];
  template: boolean;
  vanished: boolean;
}

export interface MatchSubject {
  address: string;
  /** Host name the target reported in its last connection test, if any. */
  reportedHostname?: string | null;
}

export interface MatchResult {
  guestId: string | null;
  reason: 'ip' | 'name' | 'none' | 'ambiguous';
  candidates: string[];
}

export function normaliseAddress(address: string): string {
  return address.trim().toLowerCase().replace(/^fake:/, '').replace(/^\[(.*)\]$/, '$1');
}

const shortName = (s: string | null | undefined) => (s ? s.trim().toLowerCase().split('.')[0] : '');

export function matchGuest(subject: MatchSubject, guests: GuestCandidate[]): MatchResult {
  const live = guests.filter((g) => !g.template && !g.vanished);
  const addr = normaliseAddress(subject.address);

  if (net.isIP(addr)) {
    const byIp = live.filter((g) => g.ips.some((ip) => ip.toLowerCase() === addr));
    if (byIp.length === 1) return { guestId: byIp[0].id, reason: 'ip', candidates: [byIp[0].name] };
    if (byIp.length > 1) return { guestId: null, reason: 'ambiguous', candidates: byIp.map((g) => g.name) };
  }

  const names = new Set([net.isIP(addr) ? '' : shortName(addr), shortName(subject.reportedHostname)].filter(Boolean));
  if (names.size) {
    const byName = live.filter((g) => names.has(shortName(g.name)) || (g.hostname && names.has(shortName(g.hostname))));
    if (byName.length === 1) return { guestId: byName[0].id, reason: 'name', candidates: [byName[0].name] };
    if (byName.length > 1) return { guestId: null, reason: 'ambiguous', candidates: byName.map((g) => g.name) };
  }
  return { guestId: null, reason: 'none', candidates: [] };
}
