// API shapes used by the UI (mirrors the server's JSON).
import type { CheckLine } from './components/ui';

export type TargetKind = 'proxmox' | 'linux' | 'windows' | 'docker';

export interface TargetSettings {
  apiPort?: number;
  sshPort?: number;
  dockerSocket?: string;
  snapshotHostBeforeBatch?: boolean;
  roles?: string[];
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

export const KIND_LABEL: Record<TargetKind, string> = {
  proxmox: 'Proxmox node',
  linux: 'Linux',
  windows: 'Windows',
  docker: 'Docker host',
};
