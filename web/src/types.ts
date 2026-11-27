// API shapes used by the UI (mirrors the server's JSON).
import type { CheckLine } from './components/ui';

export type TargetKind = 'proxmox' | 'linux' | 'windows' | 'docker';

export interface TargetSettings {
  apiPort?: number;
  sshPort?: number;
  dockerSocket?: string;
  snapshotHostBeforeBatch?: boolean;
  /** Docker: new containers found on this host join this ring (item 18a). */
  newContainerRingId?: string | null;
  roles?: string[];
  /** The owner's tags, for schedules (item 16.1). */
  tags?: string[];
}

export interface Target {
  id: string;
  name: string;
  kind: TargetKind;
  address: string;
  port: number;
  zoneId: string;
  credentialId: string | null;
  sshCredentialId: string | null;
  settings: TargetSettings;
  status: string;
  statusMessage: string | null;
  facts: Record<string, unknown>;
  lastCheckedAt: string | null;
  lastOkAt: string | null;
  guestItemId: string | null;
  guestLinkManual: boolean;
  lastDiscoveryAt: string | null;
  lastDiscoveryError: string | null;
  createdAt: string;
  [key: string]: unknown;
}

export interface Credential {
  id: string;
  name: string;
  kind: 'ssh_key' | 'proxmox_token';
  username: string;
  zoneId: string;
  secretHolder: string;
  publicInfo: { keyType?: string; publicKey?: string; fingerprint?: string; generated?: boolean };
  usedBy: number;
  createdAt: string;
}

export interface NeedsTrust {
  kind: 'ssh' | 'tls';
  host: string;
  port: number;
  fingerprint: string;
  changed: boolean;
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
  stage?: string;
  hint?: string;
  checks: CheckLine[];
  facts: Record<string, unknown>;
  needsTrust?: NeedsTrust;
}

export interface TrustedIdentity {
  id: string;
  kind: 'ssh' | 'tls';
  host: string;
  port: number;
  fingerprint: string;
  trustedAt: string;
}

export interface InventoryItem {
  id: string;
  targetId: string;
  kind: 'node' | 'vm' | 'lxc' | 'container';
  externalId: string;
  name: string;
  parentId: string | null;
  data: Record<string, unknown>;
  firstSeenAt: string;
  lastSeenAt: string;
  vanishedAt: string | null;
  isNew: boolean;
}

export interface TreeTarget {
  target: Target;
  containers: InventoryItem[];
}

export interface InventoryTreeData {
  hypervisors: Array<{ target: Target; nodes: Array<{ item: InventoryItem; guests: Array<{ item: InventoryItem; targets: TreeTarget[] }> }> }>;
  standalone: Array<TreeTarget & { match: { reason: string; candidates: string[] } }>;
  counts: { new: number; vanished: number };
}

export interface ContainerState {
  name: string;
  image: string;
  tag: string;
  runningDigest: string | null;
  registryDigest: string | null;
  updateAvailable: boolean | null;
  imageAgeDays: number | null;
  error?: string;
}

export interface TargetStateData {
  collectedAt: string;
  os?: { name: string; version: string; build?: string | null; kernel?: string | null; eol: { isEol: boolean; date: string | null; note: string } | null };
  packageManager?: string | null;
  rebootRequired: boolean | null;
  uptimeSeconds?: number | null;
  lastInstallAt?: string | null;
  proxmox?: { pveVersion: string; runningKernel: string; newestKernel: string | null; kernelUpgradePending: boolean; rootFsType: string; rootIsZfs: boolean; majorUpgradeAvailable: string | null };
  containers?: ContainerState[];
  warnings: string[];
}

export interface StateSummary {
  targetId: string;
  attemptedAt: string;
  ok: boolean;
  error: string | null;
  collectedAt: string | null;
  state: TargetStateData | null;
  pending: number;
  security: number;
  oldestPendingSince: string | null;
}

/** Item 47: the CVEs an update fixes, which of them are known exploited (CISA), who says so and when it was fetched. */
export interface UpdateFixInfo {
  cves: string[];
  kev: string[];
  source: string;
  fetchedAt: string;
}

export interface PendingUpdateRow {
  id: string;
  subject: string;
  name: string;
  currentVersion: string | null;
  newVersion: string;
  security: boolean;
  severity: string | null;
  data: { advisories?: string[]; cves?: string[]; title?: string | null };
  firstSeenAt: string;
  /** Held back after a rollback (item 18b): this version was part of a run that was rolled back, and is skipped until released. */
  heldAt: string | null;
  heldByJobId: string | null;
  /** Item 47: what a confirmed source says this update fixes; null when nothing is known. */
  fixes?: UpdateFixInfo | null;
}

export const KIND_LABEL: Record<TargetKind, string> = {
  proxmox: 'Proxmox node',
  linux: 'Linux',
  windows: 'Windows',
  docker: 'Docker host',
};
