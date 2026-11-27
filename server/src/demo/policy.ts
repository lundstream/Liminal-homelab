// Item 44 (D-206): what a visitor may change in the demo. An allow-list, so anything new is refused
// until someone decides it is safe: looking around, dry runs, patch jobs, approvals, rings, holds,
// checks and schedules on the pretend machines. Everything that would add a connection, change how
// the app reaches out (mail, channels, a language model, a backup server, module addresses) or stop
// the app is switched off, and so is anything that could lock a visitor out (item 55: the second factor,
// ending other sessions; the sign-in delay per user name is off in the demo, auth/ratelimit.ts).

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

/** The words a refused request gets. */
export function demoRefusal(method: string, route: string | undefined): string {
  return route && LOCKOUT.has(`${method} ${route}`) ? DEMO_LOCKOUT_REFUSED : DEMO_ACTION_REFUSED;
}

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

/** Whether the demo lets this request through. GET and HEAD always read only. */
export function demoAllows(method: string, route: string | undefined): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (!route) return false;
  return ALLOWED.has(`${method} ${route}`);
}

/** For the tests: every pattern the list names. */
export function demoAllowList(): string[] {
  return [...ALLOWED];
}
