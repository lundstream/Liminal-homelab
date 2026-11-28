// Item 55: the actions that ask for the second factor again, in one table. With the second factor on, a
// request to one of these routes is refused (403, code `step_up_required`) unless a code was entered on the
// same session in the last five minutes; the UI then asks for a code in a small dialog and retries.
//
// What is on it: adding or changing a connection (targets and credentials, and anything that changes an
// address, key, token or trust), every route that stores a secret (anything that calls `box.seal` from a
// request), new code that runs on the machines (scripts and software packages, item 58), updating the app
// itself, and turning the second factor off or making new recovery codes. A route that seals a secret
// while not on this table is refused when it tries (`sealTripwire`, installed in http/app.ts), and the
// test "every box.seal in the code is accounted for" (http/signin.test.ts) fails when a `box.seal` call
// appears that the table does not account for. Removing a secret (DELETE) and ending a connection are left
// out: they cannot send a secret anywhere. Running what the owner already wrote (Patch now, Run now) is
// daily work and is left out too, and so is a schedule without a secret: it runs only scripts and packages whose code
// went through this table, on the machines its preview showed. Item 65c: a health check is on the table (a command it
// runs later on the machine, or an address it calls). Reading a certificate (a TLS handshake), a portal (a link, never
// fetched) and the log collection (the app's own read-only commands) store nothing that runs or is sent elsewhere.
import { AsyncLocalStorage } from 'node:async_hooks';

export const STEP_UP_WINDOW_MS = 5 * 60_000;
export const STEP_UP_CODE = 'step_up_required';
export const STEP_UP_MESSAGE = 'This changes a connection, a secret, code that runs on your machines, the app itself or the second factor: enter a code from your authenticator app first.';

export interface StepUpRoute {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** The route as Fastify names it. */
  url: string;
  /** What it changes, for the reader of this table. */
  what: string;
  /** Only when this is true of the body: the route stores a secret only when it is given one. */
  when?: (body: unknown) => boolean;
}

const obj = (b: unknown): Record<string, unknown> => (b && typeof b === 'object' ? (b as Record<string, unknown>) : {});

/** A schedule's body that sets a secret parameter (a value; null or '' removes one). */
export const setsScheduleSecret = (body: unknown) =>
  Object.values(obj(obj(body).secrets)).some((v) => typeof v === 'string' && v !== '');

export const STEP_UP_ROUTES: StepUpRoute[] = [
  // Connections.
  { method: 'POST', url: '/api/v1/targets', what: 'adds a machine to connect to (and may make its key)' },
  { method: 'PATCH', url: '/api/v1/targets/:id', what: "changes a machine's address, port, credential or settings" },
  { method: 'POST', url: '/api/v1/targets/:id/move', what: 'moves a machine to another zone, with other credentials' },
  { method: 'PUT', url: '/api/v1/targets/:id/guest', what: 'links a machine to the guest its snapshots and rollbacks act on' },
  { method: 'POST', url: '/api/v1/credentials', what: 'adds an SSH key or API token' },
  { method: 'PATCH', url: '/api/v1/credentials/:id', what: 'replaces an SSH key or API token' },
  { method: 'POST', url: '/api/v1/credentials/:id/move', what: 'moves a credential to another zone' },
  { method: 'POST', url: '/api/v1/trust', what: 'trusts a host key or certificate' },
  // Secrets the app keeps.
  { method: 'PUT', url: '/api/v1/settings/mail', what: 'the mail server and its password' },
  { method: 'PUT', url: '/api/v1/settings/llm', what: 'the language model and its key' },
  { method: 'PUT', url: '/api/v1/backups', what: 'the backup server and its token' },
  { method: 'POST', url: '/api/v1/channels', what: "a notification channel's address and token" },
  { method: 'PUT', url: '/api/v1/modules/:id/endpoints/:name', what: "a module's address and its key" },
  { method: 'POST', url: '/api/v1/schedules', what: "a schedule's secret parameters", when: setsScheduleSecret },
  { method: 'PUT', url: '/api/v1/schedules/:id', what: "a schedule's secret parameters", when: setsScheduleSecret },
  // Item 58 (the review): new code that runs as root or SYSTEM on the machines, with or without a secret.
  // Running a script or package the owner already wrote stays daily work, like Patch now.
  { method: 'POST', url: '/api/v1/scripts', what: 'a new script, run as root or SYSTEM on the machines it is given' },
  { method: 'POST', url: '/api/v1/scripts/:id/versions', what: "a new version of a script's code" },
  { method: 'POST', url: '/api/v1/modules/software/packages', what: 'a new software package and how it installs' },
  { method: 'POST', url: '/api/v1/modules/software/packages/:id/versions', what: 'a new version of how a package installs' },
  // Item 65c (the second review): a health check is a command the app later runs on the machine, or an address it calls.
  { method: 'POST', url: '/api/v1/targets/:id/health-checks', what: 'a health check: a command run on the machine after each job, or an address the app calls' },
  // Item 56: the app updates itself, and the address it fetches its versions from.
  { method: 'POST', url: '/api/v1/self/update', what: 'updates the app itself to another version' },
  { method: 'PUT', url: '/api/v1/self/update/remote', what: 'confirms the address the app fetches its own versions from' },
  // The second factor itself.
  { method: 'POST', url: '/api/v1/auth/second-factor/setup', what: 'a new second factor secret (refused while one is on)' },
  { method: 'POST', url: '/api/v1/auth/second-factor/recovery-codes', what: 'new recovery codes, shown once' },
  { method: 'DELETE', url: '/api/v1/auth/second-factor', what: 'turns the second factor off' },
];

const BY_ROUTE = new Map(STEP_UP_ROUTES.map((r) => [`${r.method} ${r.url}`, r]));

/** The table's entry for this request, or null when it does not need the second factor again. */
export function stepUpRule(method: string, url: string | undefined, body: unknown): StepUpRoute | null {
  if (!url) return null;
  const rule = BY_ROUTE.get(`${method} ${url}`);
  if (!rule) return null;
  return !rule.when || rule.when(body) ? rule : null;
}

export function stepUpFresh(stepUpAt: Date | null, now: Date): boolean {
  if (!stepUpAt) return false;
  const age = now.getTime() - stepUpAt.getTime();
  return age >= 0 && age < STEP_UP_WINDOW_MS;
}

// ---- The tripwire: a secret stored by a request that is not on the table --------------------------------

interface RequestScope {
  method: string;
  url: string;
  /** Set once the route and body are known (preValidation): the request is on the table. */
  onTable: boolean;
}

export const requestScope = new AsyncLocalStorage<RequestScope>();

/** For SecretBox.onSeal: refuses a seal made inside a request that is not on the step-up table. */
export function sealTripwire(context: string): void {
  const scope = requestScope.getStore();
  if (!scope || scope.onTable) return;
  const kind = context.split(':')[0];
  throw new Error(`${scope.method} ${scope.url} stores a secret (${kind}) but is not on the step-up table in auth/step-up.ts`);
}
