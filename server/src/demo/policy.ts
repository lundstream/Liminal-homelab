// Item 44 (D-206): what a visitor may change in the demo. An allow-list, so anything new is refused
// until someone decides it is safe: looking around, dry runs, patch jobs, approvals, rings, holds,
// checks and schedules on the pretend machines. Everything that would add a connection, change how
// the app reaches out (mail, channels, a language model, a backup server, module addresses) or stop
// the app is switched off, and so is anything that could lock a visitor out (item 55: the second factor,
// ending other sessions; the sign-in delay per user name is off in the demo, auth/ratelimit.ts).
//
// Item 57: the public variant (LIMINAL_PUBLIC_DEMO=1) is shared by strangers between its resets, so it
// narrows the list to actions that only replay the pretend home; anything that keeps text a visitor
// typed, or rearranges the story for the next visitor, is refused there too (PUBLIC_ALLOWED below).

export const DEMO_ACTION_REFUSED =
  'Switched off in the demo: this would add a connection or reach outside the pretend home. Install the app on a VM of your own to use it (README.md).';

/**
 * Item 55: refused like everything else that is not on the list, in words that say why. The demo has one
 * account for every visitor: a second factor, or ending other sessions, would lock the others out.
 */
export const DEMO_LOCKOUT_REFUSED =
  'Switched off in the demo: every visitor shares one account here, and this would lock the others out. Install the app on a VM of your own to use it (README.md).';

const LOCKOUT = new Set([
  'POST /api/v1/auth/second-factor/setup',
  'POST /api/v1/auth/second-factor/enable',
  'POST /api/v1/auth/second-factor/recovery-codes',
  'DELETE /api/v1/auth/second-factor',
  'POST /api/v1/auth/step-up',
  'POST /api/v1/auth/sessions/end-others',
  'DELETE /api/v1/auth/sessions/:id',
]);


/** Item 57: allowed in the demo on a visitor's own computer, refused in the public variant. */
export const PUBLIC_DEMO_REFUSED =
  'Switched off in the public demo: everyone who visits shares it, so it keeps nothing a visitor types or sets up for the next one. Start the demo on your own computer to try this (docs/demo.md).';

/** Item 57: a read the public variant does not show. */
export const PUBLIC_DEMO_HIDDEN =
  'Not shown in the public demo: it would show what other visitors typed and the addresses they came from.';

/** Method and route pattern, as Fastify names them. */
const ALLOWED = new Set([
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/logout',
  // Jobs on the pretend machines: dry run, patch now, container updates, approve, stop.
  'POST /api/v1/jobs',
  'POST /api/v1/jobs/:id/approve',
  'POST /api/v1/jobs/:id/cancel',
  // What the app reads from the pretend machines.
  'POST /api/v1/targets/:id/test',
  'POST /api/v1/targets/:id/preflight',
  'POST /api/v1/targets/:id/collect',
  'POST /api/v1/targets/:id/helper',
  'POST /api/v1/inventory/discover',
  'POST /api/v1/inventory/:id/acknowledge',
  'DELETE /api/v1/inventory/:id',
  'POST /api/v1/findings/scan',
  'POST /api/v1/findings/:id/acknowledge',
  'POST /api/v1/findings/:id/unacknowledge',
  // Policy: rings, membership, exclusions, holds.
  'POST /api/v1/rings',
  'PATCH /api/v1/rings/:id',
  'DELETE /api/v1/rings/:id',
  'PUT /api/v1/targets/:id/ring',
  'PUT /api/v1/targets/:id/exclusion',
  'PUT /api/v1/containers/ring',
  'PUT /api/v1/containers/:id/exclusion',
  'DELETE /api/v1/pending-updates/:id/hold',

  // Health checks run on the pretend machines (by the fake providers, never by the app itself).
  'POST /api/v1/targets/:id/health-checks',
  'DELETE /api/v1/health-checks/:id',
  // Scripts and schedules: run on the pretend machines only.
  'POST /api/v1/scripts',
  'PATCH /api/v1/scripts/:id',
  'POST /api/v1/scripts/:id/versions',
  // The preview only reads (which machines, the next runs); the form cannot save without it (found by
  // the review in item 51: a visitor could make a script but never a schedule).
  'POST /api/v1/schedules/preview',
  'POST /api/v1/schedules',
  'PUT /api/v1/schedules/:id',
  'DELETE /api/v1/schedules/:id',
  'POST /api/v1/schedules/:id/pause',
  'POST /api/v1/schedules/:id/resume',
  'POST /api/v1/schedules/:id/run',
  // Portals are links the browser opens; the server never fetches them.
  'POST /api/v1/portals',
  'PUT /api/v1/portals/:id',
  'DELETE /api/v1/portals/:id',
  'PUT /api/v1/portals-wall',
  // The software module: packages are records; installs run on the pretend machines.
  'POST /api/v1/modules/software/packages',
  'POST /api/v1/modules/software/packages/:id/versions',
  'POST /api/v1/modules/software/packages/:id/archive',
  'POST /api/v1/modules/software/files',
]);

/**
 * Item 57: the public variant's list, a subset of ALLOWED. Each entry replays the pretend home and
 * keeps no text a visitor typed: signing in and out, Dry run and Patch now (container names are checked
 * against the pretend host's containers, demo/public.ts), approving the job that waits, installing the
 * pretend Windows helper, and what the app reads from the pretend machines. Job starts and sign-ins are
 * limited per address there (demo/public.ts). The reason for every entry of ALLOWED that is left out is
 * in demo/public.test.ts, one row each.
 */
const PUBLIC_ALLOWED = new Set([
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/logout',
  'POST /api/v1/jobs',
  'POST /api/v1/jobs/:id/approve',
  'POST /api/v1/targets/:id/test',
  'POST /api/v1/targets/:id/preflight',
  'POST /api/v1/targets/:id/collect',
  'POST /api/v1/targets/:id/helper',
  'POST /api/v1/inventory/discover',
  'POST /api/v1/findings/scan',
  // Offer a held version again: the next job tries it and rolls back again.
  'DELETE /api/v1/pending-updates/:id/hold',
]);

/**
 * Item 57: reads the public variant answers with PUBLIC_DEMO_HIDDEN. The audit log shows every
 * visitor's address and what a failed sign-in typed as the user name. Every read route is reviewed for
 * this list: demo/public.test.ts fails on a new one until it is listed here or among the reads shown.
 */
const PUBLIC_HIDDEN_READS = new Set([
  '/api/v1/audit',
  // Item 55: the sessions and the sign-in log show visitors' addresses, browsers and the names they typed.
  '/api/v1/auth/sessions',
  '/api/v1/auth/sign-ins',
]);

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Whether the demo lets this request through. GET and HEAD always read only. */
export function demoAllows(method: string, route: string | undefined, publicDemo = false): boolean {
  return demoRefusal(method, route, publicDemo) === null;
}

/** Why the demo refuses this request, or null when it lets it through. */
export function demoRefusal(method: string, route: string | undefined, publicDemo = false): string | null {
  if (READS.has(method)) return publicDemo && route && PUBLIC_HIDDEN_READS.has(route) ? PUBLIC_DEMO_HIDDEN : null;
  const key = `${method} ${route}`;
  if (!route || !ALLOWED.has(key)) return LOCKOUT.has(key) ? DEMO_LOCKOUT_REFUSED : DEMO_ACTION_REFUSED;
  if (publicDemo && !PUBLIC_ALLOWED.has(key)) return PUBLIC_DEMO_REFUSED;
  return null;
}

/** For the tests: every pattern the list names. */
export function demoAllowList(): string[] {
  return [...ALLOWED];
}

/** For the tests: the public variant's list and its hidden reads. */
export function publicDemoAllowList(): string[] {
  return [...PUBLIC_ALLOWED];
}

export function publicDemoHiddenReads(): string[] {
  return [...PUBLIC_HIDDEN_READS];
}
