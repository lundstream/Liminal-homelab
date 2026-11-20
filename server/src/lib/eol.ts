// End-of-life dates for the operating systems Liminal manages. A static table
// (no lookups to the internet at runtime), reviewed when releases change. Dates
// are the end of free security support: for Debian that includes the community
// LTS phase, for Ubuntu the end of standard support (not paid ESM), for Windows
// Server the end of extended support. Last reviewed: 2026-11.

interface Lifecycle {
  /** Matches /etc/os-release ID (or "windows-server", "proxmox-ve"). */
  id: string;
  /** Version prefix: VERSION_ID for Linux, major version for PVE, product for Windows. */
  version: string;
  name: string;
  eol: string;
  note?: string;
}

const TABLE: Lifecycle[] = [
  { id: 'debian', version: '10', name: 'Debian 10 (buster)', eol: '2024-06-30' },
  { id: 'debian', version: '11', name: 'Debian 11 (bullseye)', eol: '2026-08-31' },
  { id: 'debian', version: '12', name: 'Debian 12 (bookworm)', eol: '2028-06-30', note: 'regular security support ended 2026-06; now in LTS' },
  { id: 'debian', version: '13', name: 'Debian 13 (trixie)', eol: '2030-06-30' },
  { id: 'ubuntu', version: '20.04', name: 'Ubuntu 20.04 LTS', eol: '2025-05-31', note: 'paid ESM only after this date' },
  { id: 'ubuntu', version: '22.04', name: 'Ubuntu 22.04 LTS', eol: '2027-06-01' },
  { id: 'ubuntu', version: '24.04', name: 'Ubuntu 24.04 LTS', eol: '2029-05-31' },
  { id: 'ubuntu', version: '24.10', name: 'Ubuntu 24.10', eol: '2025-07-10' },
  { id: 'ubuntu', version: '25.04', name: 'Ubuntu 25.04', eol: '2026-01-15' },
  { id: 'ubuntu', version: '25.10', name: 'Ubuntu 25.10', eol: '2026-07-09' },
  { id: 'ubuntu', version: '26.04', name: 'Ubuntu 26.04 LTS', eol: '2031-05-31' },
  { id: 'rhel', version: '8', name: 'RHEL 8', eol: '2029-05-31' },
  { id: 'rhel', version: '9', name: 'RHEL 9', eol: '2032-05-31' },
  { id: 'rhel', version: '10', name: 'RHEL 10', eol: '2035-05-31' },
  { id: 'rocky', version: '8', name: 'Rocky Linux 8', eol: '2029-05-31' },
  { id: 'rocky', version: '9', name: 'Rocky Linux 9', eol: '2032-05-31' },
  { id: 'rocky', version: '10', name: 'Rocky Linux 10', eol: '2035-05-31' },
  { id: 'almalinux', version: '8', name: 'AlmaLinux 8', eol: '2029-03-01' },
  { id: 'almalinux', version: '9', name: 'AlmaLinux 9', eol: '2032-05-31' },
  { id: 'almalinux', version: '10', name: 'AlmaLinux 10', eol: '2035-05-31' },
  { id: 'fedora', version: '41', name: 'Fedora 41', eol: '2025-11-19' },
  { id: 'fedora', version: '42', name: 'Fedora 42', eol: '2026-05-13' },
  { id: 'fedora', version: '43', name: 'Fedora 43', eol: '2026-12-09', note: 'approximate: one month after Fedora 45' },
  { id: 'fedora', version: '44', name: 'Fedora 44', eol: '2027-05-19', note: 'approximate' },
  { id: 'proxmox-ve', version: '7', name: 'Proxmox VE 7', eol: '2024-07-31' },
  { id: 'proxmox-ve', version: '8', name: 'Proxmox VE 8', eol: '2026-08-31', note: 'approximate; follows Debian 12' },
  { id: 'proxmox-ve', version: '9', name: 'Proxmox VE 9', eol: '2028-08-31', note: 'approximate; follows Debian 13' },
  { id: 'windows-server', version: '2012', name: 'Windows Server 2012 / 2012 R2', eol: '2023-10-10', note: 'paid ESU only' },
  { id: 'windows-server', version: '2016', name: 'Windows Server 2016', eol: '2027-01-12' },
  { id: 'windows-server', version: '2019', name: 'Windows Server 2019', eol: '2029-01-09' },
  { id: 'windows-server', version: '2022', name: 'Windows Server 2022', eol: '2031-10-14' },
  { id: 'windows-server', version: '2025', name: 'Windows Server 2025', eol: '2034-11-14' },
  { id: 'windows-client', version: '10', name: 'Windows 10', eol: '2025-10-14', note: 'paid ESU only' },
];

export interface EolStatus {
  isEol: boolean;
  date: string | null;
  note: string;
}

export function lifecycleFor(id: string, version: string, now: Date): EolStatus | null {
  const key = id.toLowerCase();
  // Longest matching prefix wins ("24.04" before "24").
  const candidates = TABLE.filter((l) => l.id === key && (version === l.version || version.startsWith(l.version + '.')))
    .sort((a, b) => b.version.length - a.version.length);
  const hit = candidates[0];
  if (!hit) return null;
  const isEol = now.getTime() > new Date(hit.eol + 'T23:59:59Z').getTime();
  return { isEol, date: hit.eol, note: hit.note ?? (isEol ? `${hit.name} no longer gets security updates` : `${hit.name} is supported until ${hit.eol}`) };
}

/** Windows Server product from the OS build number. */
export function windowsServerProduct(build: number): string | null {
  if (build >= 26100) return '2025';
  if (build >= 20348) return '2022';
  if (build >= 17763) return '2019';
  if (build >= 14393) return '2016';
  if (build >= 9200) return '2012';
  return null;
}
