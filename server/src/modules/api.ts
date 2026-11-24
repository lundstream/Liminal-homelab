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
  | 'ui.overview';

export const MODULE_PERMISSIONS: ModulePermission[] = [
  'targets.read', 'targets.collectLogs', 'targets.state', 'findings.write', 'jobs.run', 'events.emit', 'mail.weekly', 'net.endpoints', 'ui.overview',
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

  readonly targets: ModuleTargets;
  readonly findings: ModuleFindings;
  readonly store: ModuleStore;
  readonly settings: ModuleSettings;
  readonly http: ModuleHttp;
  emit(event: ModuleEvent): Promise<void>;
  createJob(input: { type: string; targetId: string; params?: Record<string, unknown>; dryRun?: boolean; userId?: string | null }): Promise<{ jobId: string }>;
  /** An audit entry, as "module.<id>.<action>". */
  audit(action: string, details: Record<string, unknown>, userId: string | null): Promise<void>;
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
