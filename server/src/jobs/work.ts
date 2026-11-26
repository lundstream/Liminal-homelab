// Kinds of work a schedule can run (item 16): a script from the core's library, or
// an item of a module's action source (the software module's packages). Each kind
// says what an item version is, which machines it can run on, its parameters, and
// the job that runs one machine's share. The scheduler knows nothing else about them.
import type { AppContext } from '../context';
import type { ScheduleWhat } from '../db/schema';
import type { TargetRow } from '../services/targets';

export type Platform = 'linux' | 'windows';
export type WorkOp = 'run' | 'install' | 'uninstall';

export interface WorkParam {
  name: string;
  description: string;
  /** Default value (never returned for a secret one: see `hasDefault`). */
  default: string | null;
  secret: boolean;
  required: boolean;
  hasDefault: boolean;
}

export interface WorkDescription {
  /** "Script clean-tmp, version 3". */
  label: string;
  name: string;
  version: number;
  platforms: Platform[];
  params: WorkParam[];
  /** One line of what runs ("/bin/sh script, timeout 10 min, exit 0 expected"). */
  summary: string;
  ops: WorkOp[];
  /** Things the owner should know before relying on it (paths verified only against fakes). */
  notes: string[];
}

export interface WorkItem {
  itemId: string;
  name: string;
  description: string;
  platforms: Platform[];
  ops: WorkOp[];
  versions: Array<{ version: number; label: string; createdAt: string }>;
}

export interface WorkJob {
  params: Record<string, unknown>;
  stepTitles?: Record<string, string>;
}

/** Thrown when a reference is not valid (unknown item or version, wrong op); the message is for the owner. */
export class WorkError extends Error {}

export interface WorkKind {
  /** "script", or "<module>.<source>". */
  kind: string;
  /** "Script", "Software package". */
  title: string;
  /** The job type that runs one machine's share. */
  jobType: string;
  list(ctx: AppContext): Promise<WorkItem[]>;
  describe(ctx: AppContext, what: ScheduleWhat): Promise<WorkDescription>;
  /** Parameters and step titles for one machine's job (no secrets: the scheduler seals those). */
  forTarget(ctx: AppContext, what: ScheduleWhat, target: TargetRow): Promise<WorkJob>;
}

const kinds = new Map<string, WorkKind>();

export function registerWorkKind(k: WorkKind) {
  kinds.set(k.kind, k);
}

export function workKind(kind: string): WorkKind {
  const k = kinds.get(kind);
  if (!k) throw new WorkError(`"${kind}" cannot be scheduled in this installation (is its module switched off?)`);
  return k;
}

export function workKinds(): WorkKind[] {
  return [...kinds.values()];
}

/** For tests: forget a kind registered by a test. */
export function unregisterWorkKind(kind: string) {
  kinds.delete(kind);
}
