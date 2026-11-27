// Item 44 (D-206), moved to the very start by the review in item 51: in the demo the network guard is
// installed while this module is evaluated, which index.ts makes the first of all its imports. A library
// that keeps its own reference to a built-in function when it loads (ssh2 keeps child_process's spawn and
// execFile, nodemailer uses dns.resolve) then holds the guarded one. Outside the demo it does nothing.
import { loadConfig } from '../config';
import { databaseEndpoint, installNetworkGuard } from './guard';

let report: (what: string) => void = () => undefined;

function install(): (() => void) | null {
  if (process.env.LIMINAL_DEMO !== '1') return null;
  let url: string | null = null;
  try {
    url = loadConfig().databaseUrl;
  } catch {
    // The start fails on the same configuration a moment later; until then nothing at all is allowed.
  }
  return installNetworkGuard(url ? [databaseEndpoint(url)] : [], (what) => report(what));
}

/** Set when the demo's guard was installed here (null outside the demo). */
export const earlyGuard = install();

/** Where refusals are told once the logger exists. */
export function reportDemoRefusals(fn: (what: string) => void): void {
  report = fn;
}
