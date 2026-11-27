// The provider contract. Every target type (Proxmox node, Linux, Windows, Docker
// host) implements it; core logic (jobs, scheduler, routes) only talks to targets
// through these methods. This is one of the two seams kept clean for later
// products (decisions.md D-019).

export type TargetKind = 'proxmox' | 'linux' | 'windows' | 'docker';
export const TARGET_KINDS: TargetKind[] = ['proxmox', 'linux', 'windows', 'docker'];

export interface TargetSettings {
  /** Proxmox: API port (default 8006). */
  apiPort?: number;
  /** Proxmox: SSH port of the node (default 22). */
  sshPort?: number;
  /** Docker: socket path on the host (default /var/run/docker.sock). */
  dockerSocket?: string;
  /** Docker: snapshot the Docker host VM before a container batch (item 8). */
  snapshotHostBeforeBatch?: boolean;
  /** Docker: new containers found on this host join this ring (item 18a). Unset = no ring. */
  newContainerRingId?: string | null;
  /** Free-form role hints used by checks and reports ("dc", "pbs", "docker"). */
  roles?: string[];
  /** The owner's tags, for targeting schedules (item 16.1). Proxmox tags of the linked guest count too. */
  tags?: string[];
}

export interface TargetInfo {
  id: string;
  name: string;
  kind: TargetKind;
  address: string;
  /** SSH port for linux/windows/docker; unused for proxmox (see settings). */
  port: number;
  settings: TargetSettings;
}

/** Pinned identities, keyed "host:port". Trusting one is an explicit owner action. */
export interface KnownIdentities {
  ssh: Record<string, string>;
  tls: Record<string, string>;
}

export type Credential =
  | { kind: 'ssh_key'; id: string; username: string; privateKey: string; passphrase?: string }
  | { kind: 'proxmox_token'; id: string; tokenId: string; secret: string };

/** Everything a provider needs to reach one target. Built by core, never by providers. */
export interface Access {
  target: TargetInfo;
  credential: Credential;
  known: KnownIdentities;
  /** Proxmox only: the SSH key used for package upgrades on the node. */
  sshCredential?: Credential;
  /** Guests only: where the target runs, for snapshots and backups (item 7). */
  guest?: GuestPlacement;
}

// ---------------------------------------------------------------------------
// Connection test (item 2)
// ---------------------------------------------------------------------------
export interface CheckLine {
  name: string;
  ok: boolean;
  detail: string;
  /** A warning does not fail the test but is shown to the owner. */
  warning?: boolean;
  /** For a failed or warning line: what to change, and where (item 20). */
  fix?: string;
}

export interface NeedsTrust {
  kind: 'ssh' | 'tls';
  host: string;
  port: number;
  fingerprint: string;
  /** True when a different identity is pinned (possible attack or reinstall). */
  changed: boolean;
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
  /** Where it failed: dns, tcp, timeout, hostkey, tls, auth, permission, command, api. */
  stage?: string;
  hint?: string;
  checks: CheckLine[];
  facts: Record<string, string | number | boolean | null>;
  /** An identity the owner has to confirm before the test can continue. */
  needsTrust?: NeedsTrust;
}

// ---------------------------------------------------------------------------
// Inventory (item 3)
// ---------------------------------------------------------------------------
export type InventoryKind = 'node' | 'vm' | 'lxc' | 'container';

export interface DiscoveredItem {
  kind: InventoryKind;
  /** Stable within the target: node name, "node/vmid", or container name. */
  externalId: string;
  name: string;
  parentExternalId?: string;
  data: Record<string, unknown>;
}

export interface DiscoveryResult {
  items: DiscoveredItem[];
}

// ---------------------------------------------------------------------------
// State (item 4)
// ---------------------------------------------------------------------------
export interface PendingUpdate {
  /** Package name, KB article or image reference. */
  name: string;
  currentVersion?: string | null;
  newVersion?: string | null;
  security: boolean;
  severity?: string | null;
  advisories?: string[];
  cves?: string[];
  title?: string | null;
  /**
   * Item 47: the source package and its versions (apt), so a security tracker keyed by source
   * (Debian's) can say which CVEs this update fixes. `currentVersion` is the installed one's.
   */
  source?: { name: string; version: string | null; currentVersion: string | null } | null;
}

export interface OsInfo {
  name: string;
  version: string;
  id?: string;
  codename?: string | null;
  build?: string | null;
  kernel?: string | null;
  eol: { isEol: boolean; date: string | null; note: string } | null;
}

export interface ProxmoxNodeState {
  node: string;
  pveVersion: string;
  pveMajor: number;
  runningKernel: string;
  newestKernel: string | null;
  /** A newer kernel is installed than the one running: a reboot is pending. */
  kernelUpgradePending: boolean;
  rootFsType: string;
  rootIsZfs: boolean;
  rootSource: string;
  /** pve-manager candidate from apt, when it is a newer major version (reported, never applied). */
  majorUpgradeAvailable: string | null;
  /** Packages a dist-upgrade would remove. */
  removals: string[];
}

export interface ContainerState {
  name: string;
  image: string;
  tag: string;
  runningDigest: string | null;
  registryDigest: string | null;
  updateAvailable: boolean | null;
  imageCreated: string | null;
  imageAgeDays: number | null;
  compose: { project: string; service: string; workingDir: string | null; configFiles: string[] } | null;
  self: boolean;
  error?: string;
}

/** What core asks for when collecting state (it tracks when each was last done). */
export interface StateOptions {
  /** Refresh package lists first (apt-get update / dnf --refresh). */
  refreshPackageLists: boolean;
  /** Ask registries for current digests; otherwise reuse `previous` (Docker Hub limits). */
  checkRegistries: boolean;
  previous: TargetState | null;
}

export interface TargetState {
  collectedAt: string;
  reachable: boolean;
  os?: OsInfo;
  packageManager?: 'apt' | 'dnf' | 'wua' | null;
  pendingUpdates: PendingUpdate[];
  rebootRequired: boolean | null;
  uptimeSeconds?: number | null;
  /** Windows: last successful update install. */
  lastInstallAt?: string | null;
  proxmox?: ProxmoxNodeState;
  containers?: ContainerState[];
  warnings: string[];
  /** Set when the package lists were refreshed in this collection. */
  refreshedAt?: string | null;
  /** Set when registries were asked for digests in this collection. */
  registryCheckedAt?: string | null;
  /**
   * Item 49: what is installed, read in the same collection (dpkg or rpm on Linux, the registry's
   * uninstall entries on Windows). The core keeps it in its own tables, never in `target_states`.
   * Absent for targets that have no such list (Docker hosts).
   */
  installed?: InstalledList | null;
}

/** Item 49: one installed package (Linux) or program (Windows). */
export interface InstalledPackage {
  name: string;
  version: string;
  /** dpkg or rpm architecture ("amd64", "noarch"); on Windows the registry view ("x64", "x86"). '' when none. */
  arch: string;
  /** Linux: the source package, when it differs from the name. */
  source?: string | null;
  /** Windows: the entry's Publisher. */
  publisher?: string | null;
  /** Windows: the entry's InstallDate as YYYY-MM-DD, when it has a readable one. */
  installedOn?: string | null;
}

export interface InstalledList {
  /** Where it was read: dpkg-query, rpm, or the Windows registry's uninstall entries. */
  source: 'dpkg' | 'rpm' | 'registry';
  packages: InstalledPackage[];
  /** The list hit the limit or the output was cut: it is incomplete, so nothing is taken as removed. */
  truncated: boolean;
  /** Reading the list failed: the last list is kept as it was. */
  error: string | null;
}

/** Item 49: the most entries kept per machine (a Debian server has about 400 to 1500). */
export const MAX_INSTALLED = 20_000;

// ---------------------------------------------------------------------------
// Logs (item 13)
// ---------------------------------------------------------------------------
export interface LogLine {
  source: string;
  ts: string | null;
  level: string | null;
  text: string;
}

export interface CollectLogsOptions {
  since: Date;
  until: Date;
  maxLines: number;
  maxBytes: number;
  timeoutMs: number;
  windowsChannels?: string[];
}

export interface CollectedLogs {
  lines: LogLine[];
  truncated: boolean;
  facts: Record<string, string | number | boolean | null>;
}

// ---------------------------------------------------------------------------
// Patching (items 7, 8, 10)
// ---------------------------------------------------------------------------

/** What a provider step can use while a job runs. Survives restarts via `memo`. */
export interface JobIO {
  jobId: string;
  dryRun: boolean;
  /** 1 on the first run of a step; higher when a step is re-entered after a restart. */
  attempt: number;
  /** Job parameters chosen when the job was created. */
  params: Record<string, unknown>;
  /** Persisted scratch space shared by all steps of the job. */
  memo: Record<string, unknown>;
  saveMemo(): Promise<void>;
  log(line: string): Promise<void>;
  now(): Date;
  sleep(ms: number): Promise<void>;
}

export interface SafetyNet {
  kind: 'snapshot' | 'backup' | 'image' | 'restore_plan';
  description: string;
  ref: Record<string, unknown>;
}

export interface ApplyResult {
  changed: boolean;
  rebootRequired: boolean;
  summary: string;
  details?: Record<string, unknown>;
}

export type HealthCheckDef =
  | { id?: string; kind: 'tcp'; host?: string; port: number; timeoutMs?: number }
  | { id?: string; kind: 'http'; url: string; expectStatus: number; timeoutMs?: number; insecureTls?: boolean }
  | { id?: string; kind: 'command'; command: string; expectExit: number; timeoutMs?: number };

export interface HealthResult {
  ok: boolean;
  checks: CheckLine[];
}

/** Hypervisor operations a guest's provider may use for its safety net. */
export interface GuestPlacement {
  hypervisorTargetId: string;
  node: string;
  vmid: number;
  type: 'qemu' | 'lxc';
  ops: HypervisorOps;
}

export interface HypervisorOps {
  /** Sends one line per API call and its outcome to the job log (item 18d). */
  setTrace?(fn: ((line: string) => void | Promise<void>) | null): void;
  canSnapshot(node: string, type: 'qemu' | 'lxc', vmid: number): Promise<{ ok: boolean; reason: string }>;
  createSnapshot(node: string, type: 'qemu' | 'lxc', vmid: number, name: string, description: string): Promise<void>;
  rollbackSnapshot(node: string, type: 'qemu' | 'lxc', vmid: number, name: string): Promise<void>;
  deleteSnapshot(node: string, type: 'qemu' | 'lxc', vmid: number, name: string): Promise<void>;
  listSnapshots(node: string, type: 'qemu' | 'lxc', vmid: number): Promise<Array<{ name: string; description: string; snaptime: number | null }>>;
  /** Storages that accept backups, PBS first. `onNode` = storage lives on this node. */
  backupStorages(node: string): Promise<Array<{ id: string; type: string; shared: boolean }>>;
  backupGuest(node: string, type: 'qemu' | 'lxc', vmid: number, opts: { storage: string; notes: string }): Promise<{ ok: boolean; volid: string | null; storage: string; log: string }>;
  restoreBackup(node: string, type: 'qemu' | 'lxc', vmid: number, volid: string): Promise<void>;
  /**
   * What the token lacks to restore a backup over this guest, as "<privilege> on <path>" (empty:
   * nothing). Read only. Proxmox VE 8 and later check SDN.Use on every bridge the restored
   * configuration uses (item 29: found on the lab, where the guide's role could not restore).
   */
  restoreBlockers(node: string, type: 'qemu' | 'lxc', vmid: number): Promise<string[]>;
  guestStatus(node: string, type: 'qemu' | 'lxc', vmid: number): Promise<'running' | 'stopped' | 'unknown'>;
  startGuest(node: string, type: 'qemu' | 'lxc', vmid: number): Promise<void>;
  /** Other guests on the node: used to detect a second domain controller, etc. */
  listGuests(node: string): Promise<Array<{ vmid: number; type: 'qemu' | 'lxc'; name: string; status: string }>>;
  // Read-only, for the target preflight (item 20).
  /** The token's effective privileges on one ACL path ("/vms/104", "/storage/pbs"). */
  permissions(path: string): Promise<Record<string, boolean>>;
  /** The guest's configuration (disks, agent option). */
  guestConfig(node: string, type: 'qemu' | 'lxc', vmid: number): Promise<Record<string, unknown>>;
  /** Size and free space of a storage on a node; null when the node does not have it. */
  storageStatus(node: string, storage: string): Promise<{ type: string; totalBytes: number; availBytes: number; active: boolean } | null>;
  /** Whether the QEMU guest agent answers. */
  agentAnswers(node: string, vmid: number): Promise<{ ok: boolean; reason: string }>;
  // Item 56: the app's own VM (providers/self-guest.ts), never another one.
  /** Every VM and container of the cluster the token can see. */
  allGuests?(): Promise<Array<{ node: string; vmid: number; type: 'qemu' | 'lxc'; name: string; template: boolean }>>;
  /** Replaces a snapshot's description (the reason a self-update was rolled back is written there). */
  setSnapshotDescription?(node: string, type: 'qemu' | 'lxc', vmid: number, name: string, description: string): Promise<void>;
  /** Rolls back to a snapshot and starts the guest when done, without waiting: the caller may be inside it. */
  rollbackAndStart?(node: string, type: 'qemu' | 'lxc', vmid: number, name: string): Promise<string>;
}

/** What the read-only target preflight is told besides the target itself (item 20). */
export interface ReadinessOptions {
  /** Proxmox targets: the guests linked to targets, whose safety net is checked. */
  guests?: Array<{ node: string; vmid: number; type: 'qemu' | 'lxc'; name: string }>;
  /** The backup storage set in Settings, if any (the fallback safety net). */
  backupStorage?: string | null;
  /** The target's role allows a backup as its safety net (not for the backup server itself). */
  allowBackup?: boolean;
}

// ---------------------------------------------------------------------------
// Actions (item 16): a script, or a software install or removal, run on a target
// as one step of the core's job chain (safety net, health check, rollback).
// ---------------------------------------------------------------------------

/** A parameter value as it reaches the target; secret ones are never logged. */
export interface ActionParam {
  name: string;
  value: string;
  secret: boolean;
}

/** How to tell whether something is already installed. */
export type Detection =
  | { kind: 'file'; path: string }
  | { kind: 'registry'; key: string; value?: string | null; equals?: string | null }
  | { kind: 'command'; command: string; expectExit: number };

/** A file the core stores (an uploaded zip): only its name and checksum travel with the action. */
export interface ActionFile {
  id: string;
  name: string;
  sha256: string;
  size: number;
}

export type TargetAction =
  /** A script from the library: shell on Linux, PowerShell on Windows. Parameters as environment variables (shell) or named parameters (PowerShell). */
  | {
    kind: 'script'; language: 'sh' | 'powershell'; name: string; version: number; body: string; params: ActionParam[];
    expectedExitCodes: number[]; timeoutSeconds: number;
    /** Installs by script (item 16.3): what tells that it is already there. */
    detection?: Detection | null; op?: 'run' | 'install';
  }
  /** A package of the distribution's package manager (apt or dnf). */
  | { kind: 'package'; op: 'install' | 'uninstall'; name: string; version: string | null; timeoutSeconds: number }
  /** A zip package on Windows: checksum verified on the target, extracted to a temp folder, command run as SYSTEM. */
  | {
    kind: 'zip'; op: 'install' | 'uninstall'; file: ActionFile; installCommand: string; uninstallCommand: string | null;
    detection: Detection | null; expectedExitCodes: number[]; timeoutSeconds: number;
  }
  /** A winget package id on Windows, optionally a pinned version, run as SYSTEM. */
  | { kind: 'winget'; op: 'install' | 'uninstall'; id: string; version: string | null; timeoutSeconds: number };

export interface ActionResult {
  exitCode: number | null;
  /** One line for the job summary ("exit 0 after 12 s", "Installed tree 2.1.1-2"). */
  summary: string;
  changed: boolean;
}

/** Read-only: what the target says about an action before it runs. */
export interface ActionInspection {
  lines: CheckLine[];
  /** For installs: true when already installed (as asked), false when not, null when it cannot be told without running something. */
  installed: boolean | null;
  /** What was found ("tree 2.1.1-2 is installed"). */
  detail: string;
  /** The exact command a real run would start, for the dry run's plan. */
  command?: string;
}

/** Where the core keeps uploaded files; providers only read them through this. */
export interface AttachmentSource {
  read(file: ActionFile): Promise<Buffer>;
}

/** Up or down, and for how long (to see that a reboot really happened). */
export interface ProbeResult {
  up: boolean;
  uptimeSeconds: number | null;
  error?: string;
}

// ---------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------
export interface Provider {
  readonly kind: TargetKind;
  testConnection(a: Access): Promise<ConnectionTest>;
  discover(a: Access): Promise<DiscoveryResult>;
  getState(a: Access, opts: StateOptions): Promise<TargetState>;
  collectLogs(a: Access, opts: CollectLogsOptions): Promise<CollectedLogs>;
  prepareSafetyNet(a: Access, io: JobIO): Promise<SafetyNet>;
  applyUpdates(a: Access, io: JobIO): Promise<ApplyResult>;
  healthCheck(a: Access, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult>;
  rollback(a: Access, net: SafetyNet, io: JobIO): Promise<void>;
  /** Target-specific preflight checks (free disk, helper present, ...). Additions to the brief's seven (D-065). */
  preflight(a: Access, io: JobIO): Promise<CheckLine[]>;
  /**
   * The owner's read-only preflight (item 20): will a patch job work here? Checks
   * what the connection test does not (that one runs first); changes nothing.
   */
  readiness(a: Access, opts: ReadinessOptions): Promise<CheckLine[]>;
  reboot(a: Access, io: JobIO): Promise<void>;
  probe(a: Access): Promise<ProbeResult>;
  /** Item 16: what the target says about an action, read only (helper version, winget, detection). */
  inspectAction?(a: Access, action: TargetAction, io: JobIO): Promise<ActionInspection>;
  /** Item 16: runs a script or an install as root or SYSTEM; resumable through `io.memo`. */
  runAction?(a: Access, action: TargetAction, io: JobIO, files: AttachmentSource): Promise<ActionResult>;
  /** Proxmox providers only: snapshot, backup and power operations on guests. */
  hypervisorOps?(a: Access): HypervisorOps;
  /** Provider-specific owner actions, e.g. "install-helper" on Windows. */
  /** `io` is set when the action runs as a job step: lines go to the job log. */
  maintenance?(a: Access, action: string, args: Record<string, unknown>, io?: JobIO): Promise<Record<string, unknown>>;
}

/** Thrown by contract methods whose work item is not built yet. */
export class NotImplementedYet extends Error {
  constructor(what: string) {
    super(`${what} is not available in this version`);
  }
}
