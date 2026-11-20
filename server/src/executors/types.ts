// Executors (item 17). Each zone has an executor: the thing that opens
// connections to the zone's targets and runs job steps. Core logic calls this
// interface and never knows which implementation is behind it. Today there is
// one implementation, the core itself (executors/core.ts); a later relay would
// be a second one, running inside its zone. Nothing passed to an executor
// carries secret material: credentials are named by id and resolved by the
// executor that holds them.
import type {
  ApplyResult, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult, HealthCheckDef,
  HealthResult, JobIO, SafetyNet, StateOptions, TargetInfo, TargetState,
} from '../providers/types';

/** What core tells an executor about a target. No secrets, only references. */
export interface TargetRef {
  target: TargetInfo;
  zoneId: string;
  credentialId: string | null;
  sshCredentialId: string | null;
}

/** A new SSH key pair. `privateKey` is null when the executor keeps it itself. */
export interface GeneratedKey {
  keyType: string;
  publicKey: string;
  fingerprint: string;
  privateKey: string | null;
  /** Executor id that holds the private key ("core" today). */
  holder: string;
}

export interface Executor {
  readonly id: string;
  /** Shown in job history and the audit log. */
  readonly label: string;
  testConnection(ref: TargetRef): Promise<ConnectionTest>;
  discover(ref: TargetRef): Promise<DiscoveryResult>;
  getState(ref: TargetRef, opts: StateOptions): Promise<TargetState>;
  collectLogs(ref: TargetRef, opts: CollectLogsOptions): Promise<CollectedLogs>;
  prepareSafetyNet(ref: TargetRef, io: JobIO): Promise<SafetyNet>;
  applyUpdates(ref: TargetRef, io: JobIO): Promise<ApplyResult>;
  healthCheck(ref: TargetRef, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult>;
  rollback(ref: TargetRef, net: SafetyNet, io: JobIO): Promise<void>;
  /** Generates an SSH key pair where this executor keeps secrets. */
  generateSshKey(comment: string): Promise<GeneratedKey>;
}

export interface ZoneInfo {
  id: string;
  name: string;
  tier: string | null;
  executor: string;
}

export interface ExecutorRegistry {
  /** The executor of a zone. Throws if that executor is not available. */
  forZone(zoneId: string): Promise<{ executor: Executor; zone: ZoneInfo }>;
}
