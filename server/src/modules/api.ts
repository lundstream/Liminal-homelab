// The module interface (item 15). A module is a folder with a manifest.json and an
// index.ts that exports `register(api)`. This file is the whole surface a module
// sees: module code imports nothing else from the core (an import test enforces
// it), so it cannot reach the database, the secret box, providers, transports or
// the network except through what is handed to it here. docs/modules.md.

/** Bumped when this interface changes incompatibly. */
export const MODULE_API_VERSION = 1;

/** What a module may ask for in its manifest. Every use is checked against it. */
export type ModulePermission =
  /** List targets: name, kind, address, zone, ring. Never credentials. */
  | 'targets.read'
  /** Collect logs from targets through the zone's executor (zone rules apply). */
  | 'targets.collectLogs'
  /** Read what the core already collected about a target: OS, uptime, pending updates. */
  | 'targets.state'
  /** Report findings beside the core's own, with the same acknowledge mechanism. */
  | 'findings.write'
  /** Register job types and create jobs. */
  | 'jobs.run'
  /** Emit events: shown in the app and mailed by the notifier where configured. */
  | 'events.emit'
  /** Contribute a section to the weekly mail. */
  | 'mail.weekly'
  /** HTTP requests to endpoints the owner configured for this module, and nothing else. */
  | 'net.endpoints'
  /** Show one card on the overview while the module is on (item 22). */
  | 'ui.overview'
  /**
   * Install and remove software on targets (item 16.3): the module says what, the core runs it
   * through its schedules and its job chain (safety net, health check, rollback), as root or SYSTEM.
   */
  | 'targets.act'
  /** Accept uploaded files (zip packages, item 16.4); the core stores them with their SHA-256 and size. */
  | 'files.store'
  /** Read the findings the core already has (image vulnerabilities, security updates): CVE or advisory, package, machine, severity, fix (item 32). */
  | 'findings.read'
  /**
   * Attach a public rating (severity, score, one line, who rated it) to a CVE, which `findings.known()`
   * then gives every module with findings.read; the finding's own severity is not changed (D-191).
   */
  | 'findings.rate'
  /** Use the app's language model, set once in Settings (item 33). */
  | 'llm.use'
  /** Read what happened in a period and what waits now, as data (item 33). */
  | 'summary.read'
  /** Send a mail to the owner's recipients through the app's mail path (item 33). */
  | 'mail.send'
  /** A section on the Status page and its wall view (item 40): plain data the core draws. */
  | 'ui.status'
  /** Item 47: read the pending updates of Linux and Windows machines, with their OS release and source packages. */
  | 'updates.read'
  /** Item 47: say which CVEs a pending update fixes, from which source and when, and which are known exploited (D-209). */
  | 'updates.annotate';

export const MODULE_PERMISSIONS: ModulePermission[] = [
  'targets.read', 'targets.collectLogs', 'targets.state', 'findings.write', 'jobs.run', 'events.emit', 'mail.weekly', 'net.endpoints', 'ui.overview',
  'targets.act', 'files.store', 'findings.read', 'findings.rate', 'llm.use', 'summary.read', 'mail.send', 'ui.status',
  'updates.read', 'updates.annotate',
];

export interface ModuleManifest {
  /** Lower case, digits and dashes; also the route and storage prefix. */
  id: string;
  name: string;
  /** Semantic version of the module. */
  version: string;
  type: 'analysis' | 'automation' | 'integration';
  description: string;
  /** The MODULE_API_VERSION the module was written for. */
  apiVersion: number;
  permissions: ModulePermission[];
  /** Empty for now. Nothing reads it to decide anything; see decisions D-108 (no phone-home). */
  license: string;
  /**
   * Addresses on the internet the module needs (item 32), shown in Settings, Modules before it is
   * switched on. Nothing is fetched until the owner confirms each one as an endpoint (permission
   * net.endpoints), and requests never leave a confirmed endpoint.
   */
  network?: ModuleNetworkNeed[];
}

export interface ModuleNetworkNeed {
  /** The endpoint name the module uses with api.http. */
  name: string;
  /** The address the owner is asked to confirm (https). */
  url: string;
  /** What is fetched from it and how often, in one sentence. */
  purpose: string;
  /** If the endpoint takes an optional key: what the key changes. */
  key?: string;
}

// ---------------------------------------------------------------------------
// What a module can use.
// ---------------------------------------------------------------------------

export interface ModuleTarget {
  id: string;
  name: string;
  kind: 'proxmox' | 'linux' | 'windows' | 'docker';
  address: string;
  zoneId: string;
  ringId: string | null;
  excluded: boolean;
  /** Last connection test result ('ok', 'warning', 'unreachable', ...). */
  status: string;
}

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

/** What the core already knows about a target, from its last state collection. */
export interface TargetFacts {
  os: string | null;
  kernel: string | null;
  uptimeSeconds: number | null;
  pendingUpdates: number;
  securityUpdates: number;
  rebootRequired: boolean | null;
  roles: string[];
  collectedAt: Date | null;
}

export interface ModuleTargets {
  list(): Promise<ModuleTarget[]>;
  /** Through the target zone's executor; the module never sees a credential. */
  collectLogs(targetId: string, opts: CollectLogsOptions): Promise<CollectedLogs>;
  facts(targetId: string): Promise<TargetFacts>;
}

export type FindingSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

export interface ModuleFindingInput {
  targetId: string;
  /** Stable within the module and target: the same thing found again has the same key. */
  key: string;
  /** A container name, or "" for the target itself. */
  subject?: string;
  title: string;
  severity: FindingSeverity;
  details: Record<string, unknown>;
}

export interface ModuleFinding {
  id: string;
  targetId: string;
  key: string;
  subject: string;
  title: string;
  severity: FindingSeverity;
  details: Record<string, unknown>;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  acknowledged: boolean;
  ackReason: string | null;
}

/** Findings stored with the core's, shown on the Findings page, acknowledged the same way. */
export interface ModuleFindings {
  /** Creates or refreshes a finding. `reopen` clears an acknowledgement (a material change); it is audited. */
  report(f: ModuleFindingInput, opts?: { reopen?: boolean }): Promise<ModuleFinding>;
  /** Resolves this module's open findings on the target whose keys are not in `keep`. */
  resolveOthers(targetId: string, keep: string[]): Promise<number>;
  list(query?: { targetId?: string; open?: boolean }): Promise<ModuleFinding[]>;
  /** The open findings of the core (image vulnerabilities, security updates), read only (permission findings.read). */
  known(query?: { targetId?: string }): Promise<KnownFinding[]>;
  /**
   * Attaches public ratings to CVEs (permission findings.rate): replaces what is stored for each id.
   * Only CVE ids; at most 500 per call. Returns how many were stored.
   */
  rate(ratings: VulnRatingInput[]): Promise<number>;
}

/** A public rating of one CVE, as a module gives it (`findings.rate`). */
export interface VulnRatingInput {
  vulnId: string;
  severity: FindingSeverity;
  /** The CVSS base score, 0 to 10, when known. */
  score?: number | null;
  /** Who rated it, for example "NVD"; shown beside the rating. */
  source: string;
  /** One line on what it is. */
  summary?: string;
}

/** A rating as `findings.known()` gives it. */
export interface VulnRating { severity: FindingSeverity; score: number | null; source: string; summary: string; updatedAt: Date }

/** One open finding of the core, as a module with findings.read sees it. */
export interface KnownFinding {
  id: string;
  targetId: string;
  targetName: string;
  /** A container name, or "" for the target itself. */
  subject: string;
  /** trivy, apt, dnf or wua. */
  source: string;
  /** A CVE id when known; otherwise an advisory (RHSA-..., KB...) or "security-update:<package>". */
  vulnId: string;
  pkg: string;
  installedVersion: string | null;
  fixedVersion: string | null;
  severity: FindingSeverity;
  fixAvailable: boolean;
  title: string | null;
  firstSeenAt: Date;
  acknowledged: boolean;
  /**
   * The pending update for it, if the core knows one: the package's update on the machine, or a
   * newer image for the container (which may or may not fix it until it is scanned). `held`: the
   * version was held back after a rollback.
   */
  pendingUpdate: { name: string; version: string | null; held: boolean } | null;
  /**
   * A public rating of this CVE that a module attached (`findings.rate`, D-191), for example the
   * NVD's through the vulnerability watch; `severity` above stays the scanner's own. Null when none.
   */
  rating: VulnRating | null;
}

export interface ModuleRecord<T = Record<string, unknown>> {
  id: string;
  key: string | null;
  ts: Date;
  data: T;
}

export interface RecordQuery {
  /** Top-level fields of `data` that must equal these values. */
  where?: Record<string, string | number | boolean | null>;
  since?: Date;
  until?: Date;
  order?: 'asc' | 'desc';
  limit?: number;
}

/** The module's own storage: collections of JSON records, visible only to it. */
export interface ModuleStore {
  /** Inserts a record; with a key, replaces the record with that key. */
  put<T extends object>(collection: string, data: T, opts?: { key?: string; ts?: Date }): Promise<ModuleRecord<T>>;
  get<T extends object>(collection: string, key: string): Promise<ModuleRecord<T> | null>;
  find<T extends object>(collection: string, query?: RecordQuery): Promise<Array<ModuleRecord<T>>>;
  /** Removes the records matching the query (a key, or a filter); returns how many. */
  remove(collection: string, query: RecordQuery & { key?: string }): Promise<number>;
}

export interface MigrationContext {
  /** An index on a top-level field of one collection's records. */
  index(collection: string, field: string): Promise<void>;
  store: ModuleStore;
}

/** Applied once each, in order, at startup; recorded so they never run twice. */
export interface ModuleMigration {
  id: string;
  up(m: MigrationContext): Promise<void>;
}

export interface ModuleSettings {
  get<T>(name: string, fallback: T): Promise<T>;
  set(name: string, value: unknown): Promise<void>;
}

/** An endpoint the owner configured for the module (an AI backend, say). */
export interface ModuleEndpoint {
  name: string;
  url: string;
  hasSecret: boolean;
}

export interface ModuleHttpRequest {
  method?: 'GET' | 'POST';
  /** Appended to the endpoint's URL; must stay on the endpoint's origin. */
  path?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Puts the endpoint's secret into this header ("x-api-key", or "Authorization" with prefix "Bearer "). The module never sees it. */
  secretHeader?: { header: string; prefix?: string };
}

export interface ModuleHttpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
}

export interface ModuleHttp {
  endpoint(name: string): Promise<ModuleEndpoint | null>;
  request(endpoint: string, req: ModuleHttpRequest): Promise<ModuleHttpResponse>;
  /**
   * Item 47: a large JSON answer read as it arrives, keeping only the values whose path `select`
   * accepts (paths no deeper than `maxDepth`); nothing else is held. Same endpoint rules as `request`.
   * A 304 (with an If-Modified-Since header the module sent) has no values.
   */
  jsonValues(endpoint: string, req: ModuleHttpRequest & {
    select: (path: Array<string | number>) => boolean;
    maxDepth: number;
    /** At most this many bytes are read (default 128 MB). */
    maxBytes?: number;
  }): Promise<{ status: number; headers: Record<string, string>; values: Array<{ path: Array<string | number>; value: unknown }>; bytes: number }>;
}

/** Item 47: a machine's pending updates, as `updates.pending()` gives them. */
export interface ModuleMachineUpdates {
  targetId: string;
  targetName: string;
  kind: 'linux' | 'windows';
  /** From the last state collection: "debian", "ubuntu", "windows"; the release's codename and version. */
  os: { id: string; codename: string | null; version: string } | null;
  packageManager: string | null;
  collectedAt: string | null;
  updates: Array<{
    id: string;
    name: string;
    currentVersion: string | null;
    newVersion: string;
    security: boolean;
    heldAt: string | null;
    /** apt: the source package and its versions (candidate and installed). */
    source: { name: string; version: string | null; currentVersion: string | null } | null;
    /** What the machine itself reported (Windows Update's own CVE list, a KB title). */
    cves: string[];
    title: string | null;
  }>;
}

export interface ModuleUpdateFix {
  pendingUpdateId: string;
  /** CVE ids only. */
  cves: string[];
  /** The subset of `cves` in CISA's catalogue of known exploited vulnerabilities. */
  kev: string[];
  /** Who says so, short ("Debian security tracker"). */
  source: string;
  /** When that source's data was fetched (ISO time). */
  fetchedAt: string;
}

export interface ModuleUpdates {
  /** Open pending updates of every Linux and Windows target (permission updates.read). */
  pending(): Promise<ModuleMachineUpdates[]>;
  /**
   * What each pending update fixes (permission updates.annotate). Replaces this module's earlier
   * statements for the same updates; an update whose list is empty is removed.
   */
  annotate(list: ModuleUpdateFix[]): Promise<number>;
}

export interface ModuleEvent {
  type: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  targetId?: string | null;
  dedupeKey?: string;
  /** Mail it right away (when mail is set up); otherwise it is shown in the app and the weekly mail only. */
  mailNow?: boolean;
}

export interface ModuleLog {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

// ---------------------------------------------------------------------------
// What a module registers.
// ---------------------------------------------------------------------------

export interface ModuleRequest {
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  /** The signed-in owner. */
  userId: string;
}

export interface ModuleRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Below /api/v1/modules/<id>; starts with "/". */
  path: string;
  /** Fastify JSON schema for params, querystring and body. */
  schema?: Record<string, unknown>;
  handler(req: ModuleRequest): Promise<unknown>;
}

export interface ModuleJobIO {
  jobId: string;
  dryRun: boolean;
  attempt: number;
  params: Record<string, unknown>;
  memo: Record<string, unknown>;
  saveMemo(): Promise<void>;
  log(line: string): Promise<void>;
  now(): Date;
}

export interface ModuleStepContext {
  io: ModuleJobIO;
  target: ModuleTarget;
  setPlan(plan: Record<string, unknown>): Promise<void>;
}

export interface ModuleStep {
  key: string;
  title: string;
  inDryRun?: boolean;
  onError?: 'fail' | 'continue';
  when?: (memo: Record<string, unknown>) => boolean;
  run(s: ModuleStepContext): Promise<void | { skip: string }>;
}

export interface ModuleJobType {
  /** Registered as "<module id>.<name>". */
  name: string;
  title: string;
  steps: ModuleStep[];
  finish(memo: Record<string, unknown>, dryRun: boolean): { status: 'succeeded' | 'failed'; summary: string };
}

export interface ModulePage {
  /** The UI route, below /m/<id>. "" is the module's main page. */
  path: string;
  title: string;
  /** Show it in the main menu. */
  nav?: boolean;
  /** Item 53: the menu group it belongs in (what a person wants to do there); "machines" when left out. */
  group?: 'overview' | 'machines' | 'patching';
}

export interface ModuleBackgroundTask {
  name: string;
  intervalMs: number | (() => Promise<number>);
  run(): Promise<void>;
}

export interface WeeklySection {
  title: string;
  lines: string[];
  /** True when something in it needs the owner (the weekly mail is then not "all fine"). */
  attention: boolean;
}

/**
 * A card on the overview (item 22). Plain data: the core draws it, so the web app
 * never loads module code for it. Shown only while the module is loaded.
 */
export interface OverviewCard {
  title: string;
  /** How the card is marked; always shown with a word, never colour alone. */
  tone: 'ok' | 'info' | 'warning' | 'critical';
  /** One line, the most important thing. */
  headline: string;
  detail?: string;
  /** What the owner can do about it. */
  action?: string;
  /** Where the full story is: a page of this module ("" is its main page). */
  link?: { label: string; page: string };
  /** When the card's content is from. */
  at?: Date | null;
}

// ---------------------------------------------------------------------------
// Item 40: a section on the Status page and its wall view. Plain data the core draws: the web app
// never loads module code for it. A link must be http or https; the page opens it in a new tab
// without a referrer or an opener.
// ---------------------------------------------------------------------------
export interface StatusSection {
  title: string;
  rows: Array<{ name: string; state: 'ok' | 'warning' | 'critical' | 'unknown'; text: string; at?: Date | null; link?: string | null }>;
  /** One line under the title. */
  note?: string;
}

// ---------------------------------------------------------------------------
// Item 16.3: work on targets. A module describes items with versions (software
// packages); the core schedules them and runs them with its own job chain. The
// module never runs anything on a target itself.
// ---------------------------------------------------------------------------

/** How to tell that something is installed (Windows zip packages, Linux script installs). */
export type ModuleDetection =
  | { kind: 'file'; path: string }
  | { kind: 'registry'; key: string; value?: string | null; equals?: string | null }
  | { kind: 'command'; command: string; expectExit: number };

/** What one version of an item does on a target. The core turns it into a job. */
export type ModuleAction =
  /** A package of the distribution's package manager (apt or dnf). */
  | { kind: 'package'; name: string; version: string | null; timeoutSeconds: number }
  /** A script from the core's library, at a pinned version; installs only. */
  | { kind: 'library-script'; scriptId: string; scriptVersion: number; detection: ModuleDetection | null }
  /** A zip the core stores (api.files), its install and optional uninstall command, run as SYSTEM. */
  | { kind: 'zip'; fileId: string; installCommand: string; uninstallCommand: string | null; detection: ModuleDetection | null; expectedExitCodes: number[]; timeoutSeconds: number }
  /** A winget package id, optionally a pinned version. */
  | { kind: 'winget'; id: string; version: string | null; timeoutSeconds: number };

export interface ModuleActionItem {
  id: string;
  name: string;
  description: string;
  platform: 'linux' | 'windows';
  ops: Array<'install' | 'uninstall'>;
  versions: Array<{ version: number; label: string; createdAt: Date }>;
}

export interface ModuleActionDetail {
  name: string;
  platform: 'linux' | 'windows';
  ops: Array<'install' | 'uninstall'>;
  /** One line for the schedule form ("apt or dnf package htop"). */
  summary: string;
  action: ModuleAction;
  notes?: string[];
}

export interface ModuleActionSource {
  /** Registered as the kind of work and job type "<module id>.<name>". */
  name: string;
  title: string;
  list(): Promise<ModuleActionItem[]>;
  /** One version of one item; null when there is no such item or version. A saved version must never change. */
  get(itemId: string, version: number): Promise<ModuleActionDetail | null>;
}

/** A file the core stores for this module (uploaded through /api/v1/modules/<id>/files). */
export interface ModuleFile {
  id: string;
  name: string;
  size: number;
  sha256: string;
  /** The file starts like a zip archive. */
  isZip: boolean;
  createdAt: Date;
}

export interface ModuleFiles {
  /** A file this module stored; null when it is not this module's. */
  info(id: string): Promise<ModuleFile | null>;
}

export interface ModuleApi {
  readonly manifest: ModuleManifest;
  readonly log: ModuleLog;
  now(): Date;

  route(def: ModuleRoute): void;
  migrations(list: ModuleMigration[]): void;
  jobType(def: ModuleJobType): void;
  page(def: ModulePage): void;
  background(task: ModuleBackgroundTask): void;
  weeklySection(fn: (from: Date, to: Date) => Promise<WeeklySection | null>): void;
  /** Contributes a card to the overview; return null to show nothing. */
  overviewCard(fn: () => Promise<OverviewCard | null>): void;
  /** A section on the Status page and the wall view (permission ui.status, item 40); null shows nothing. */
  statusSection(fn: () => Promise<StatusSection | null>): void;
  /** Items the core can schedule and run on targets with its safety chain (permission targets.act). */
  actionSource(def: ModuleActionSource): void;

  readonly targets: ModuleTargets;
  /** Files uploaded for this module (permission files.store). */
  readonly files: ModuleFiles;
  readonly findings: ModuleFindings;
  /** Item 47: pending updates and what they fix (permissions updates.read, updates.annotate). */
  readonly updates: ModuleUpdates;
  readonly store: ModuleStore;
  readonly settings: ModuleSettings;
  readonly http: ModuleHttp;
  emit(event: ModuleEvent): Promise<void>;
  createJob(input: { type: string; targetId: string; params?: Record<string, unknown>; dryRun?: boolean; userId?: string | null }): Promise<{ jobId: string }>;
  /** An audit entry, as "module.<id>.<action>". */
  audit(action: string, details: Record<string, unknown>, userId: string | null): Promise<void>;
  /** The app's one language model, set in Settings (permission llm.use, item 33). */
  readonly llm: ModuleLlm;
  /** What happened in a period and what waits now, as data (permission summary.read, item 33). */
  readonly summary: ModuleSummary;
  /** A mail to the owner's recipients through the app's mail path (permission mail.send, item 33). */
  readonly mail: ModuleMail;
  /** Whether another module is loaded and on (item 33: a report mentions what the vulnerability watch adds only when it is on). */
  moduleActive(id: string): boolean;
}

/** The language model the owner configured once for the whole app (Settings, Language model). */
export interface ModuleLlmConfig {
  kind: 'ollama' | 'openai' | 'anthropic';
  model: string;
  /** The endpoint's address (never its key). */
  url: string;
  /** True when the address is inside the owner's network: data sent to it does not leave it. */
  local: boolean;
  contextSize: number;
  maxTokens: number;
}
export interface ModuleLlm {
  config(): Promise<ModuleLlmConfig | null>;
  /**
   * One conversation. The core redacts the secrets it recognises from everything sent, sends it to
   * the configured endpoint with its sealed key, and returns the text. Throws ModuleLlmError.
   */
  chat(req: { system: string; messages: Array<{ role: 'user' | 'assistant'; content: string }>; schema?: Record<string, unknown>; timeoutMs?: number; /** What the call is for, recorded with its token counts as "<module id>.<purpose>" (item 35b). */ purpose?: string }): Promise<{ text: string; model: string; kind: string }>;
}
/** `retryable`: the model could not be reached now (try later); otherwise the request itself failed. */
export class ModuleLlmError extends Error {
  constructor(message: string, public readonly retryable: boolean) {
    super(message);
  }
}

export interface PeriodJob { jobId: string; target: string; subject: string; summary: string; status: string; finishedAt: string; link: string }
export interface PeriodSummary {
  from: string;
  to: string;
  patched: PeriodJob[];
  rolledBack: PeriodJob[];
  failedOrStopped: PeriodJob[];
  awaitingApproval: Array<{ jobId: string; target: string; subject: string; since: string; link: string }>;
  unreachable: Array<{ target: string; since: string; link: string }>;
  heldBack: Array<{ target: string; subject: string; name: string; version: string | null; link: string }>;
  /** Open findings with a fix, by severity; the worst first, at most 20 listed. */
  openWithFix: { total: number; bySeverity: Record<string, number>; worst: Array<{ id: string; severity: string; target: string; subject: string; pkg: string; fixedVersion: string | null; link: string }> };
  reviewsDue: number;
  noRing: { targets: number; containers: number; link: string };
  /** The overview's verdict right now: each thing that needs the owner, with where it is fixed. */
  attention: Array<{ severity: 'critical' | 'warning'; title: string; detail: string; link: string }>;
}
export interface ModuleSummary {
  period(from: Date, to: Date): Promise<PeriodSummary>;
}
export interface ModuleMail {
  /** Sends to the recipients in Settings, Mail; the body is redacted like every mail, and "{{app:/path}}" becomes a link into the app. `sent: false` with the reason when mail is not set up. */
  send(m: { subject: string; text: string }): Promise<{ sent: boolean; reason: string | null }>;
}

export interface ModuleDefinition {
  manifest: ModuleManifest;
  register(api: ModuleApi): void | Promise<void>;
}

/** Thrown by a module route to answer with this status and message (400, 404, 409...). */
export class ModuleRequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export class ModulePermissionError extends Error {
  constructor(moduleId: string, permission: ModulePermission) {
    super(`Module ${moduleId} did not ask for the "${permission}" permission`);
  }
}
