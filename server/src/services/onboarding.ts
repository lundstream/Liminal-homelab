// First-run guidance (item 18c): what the owner should do next, worked out from
// what exists. Nothing here is stored; a step is done when the data says so.
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { inventoryItems, jobs, targets } from '../db/schema';

export interface OnboardingStep {
  key: 'target' | 'proxmox' | 'link' | 'rings' | 'dry_run';
  title: string;
  done: boolean;
  detail: string;
  /** Where in the UI the owner does this. */
  link: string;
}

export interface NoRingCounts {
  /** Linux and Windows targets that are not excluded and have no ring. */
  targets: number;
  /** Containers that are not excluded, not vanished and have no ring. */
  containers: number;
  targetNames: string[];
}

export interface Onboarding {
  steps: OnboardingStep[];
  complete: boolean;
  /** The first step not done yet. */
  next: OnboardingStep | null;
  noRing: NoRingCounts;
  /** A Linux or Windows target that has never had a dry run, for a one-click start. */
  dryRunCandidate: { id: string; name: string } | null;
}

export async function noRingCounts(ctx: AppContext): Promise<NoRingCounts> {
  const t = await ctx.db.select({ name: targets.name }).from(targets)
    .where(and(inArray(targets.kind, ['linux', 'windows']), eq(targets.excluded, false), isNull(targets.ringId)))
    .orderBy(targets.name);
  const [c] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(inventoryItems)
    .where(and(
      eq(inventoryItems.kind, 'container'), isNull(inventoryItems.vanishedAt), eq(inventoryItems.excluded, false),
      isNull(inventoryItems.ringId), sql`coalesce((${inventoryItems.data}->>'self')::boolean, false) = false`,
    ));
  return { targets: t.length, containers: c?.n ?? 0, targetNames: t.map((r) => r.name).slice(0, 20) };
}

export async function onboarding(ctx: AppContext): Promise<Onboarding> {
  const all = await ctx.db.select({ id: targets.id, name: targets.name, kind: targets.kind, status: targets.status, guestItemId: targets.guestItemId })
    .from(targets).orderBy(targets.name);
  const guests = all.filter((t) => t.kind === 'linux' || t.kind === 'windows');
  const proxmox = all.filter((t) => t.kind === 'proxmox');
  const connected = all.filter((t) => t.status === 'ok' || t.status === 'warning');
  const unlinked = guests.filter((t) => !t.guestItemId);
  const noRing = await noRingCounts(ctx);

  const dryRuns = await ctx.db.select({ targetId: jobs.targetId }).from(jobs)
    .where(and(eq(jobs.dryRun, true), eq(jobs.status, 'succeeded'), ne(jobs.type, 'windows_helper')));
  const triedIds = new Set(dryRuns.map((d) => d.targetId));
  const candidate = guests.find((g) => !triedIds.has(g.id) && (g.status === 'ok' || g.status === 'warning')) ?? null;

  const steps: OnboardingStep[] = [
    {
      key: 'target',
      title: 'Add a machine and pass its connection test',
      done: connected.length > 0,
      detail: all.length === 0 ? 'Start with the Proxmox node, then the guests to patch.'
        : connected.length ? `${connected.length} of ${all.length} machine(s) connect.`
        : `${all.length} machine(s) added; none has passed its connection test yet. Run Test on the Machines page.`,
      link: '/machines',
    },
    {
      key: 'proxmox',
      title: 'Add the Proxmox node',
      done: proxmox.length > 0,
      detail: proxmox.length ? `${proxmox.map((p) => p.name).join(', ')} added.`
        : 'Patching takes a snapshot or backup of each guest first; that needs the Proxmox node and an API token.',
      link: '/machines',
    },
    {
      key: 'link',
      title: 'Link each guest to its Proxmox VM',
      // A homelab with only Docker hosts has no guests to link.
      done: (guests.length > 0 && unlinked.length === 0) || (guests.length === 0 && all.some((t) => t.kind === 'docker')),
      detail: guests.length === 0 ? 'Add the Linux and Windows machines to patch.'
        : unlinked.length ? `Not linked yet: ${unlinked.slice(0, 8).map((u) => u.name).join(', ')}${unlinked.length > 8 ? ', …' : ''}. Matching uses IP or host name; set it by hand under Edit if it does not match.`
        : 'Every guest has its VM, so it has a safety net.',
      link: '/machines',
    },
    {
      key: 'rings',
      title: 'Put machines and containers in a ring',
      done: all.some((t) => t.kind !== 'proxmox') && noRing.targets === 0 && noRing.containers === 0,
      detail: noRing.targets || noRing.containers
        ? `${noRing.targets} machine(s) and ${noRing.containers} container(s) have no ring, so they are never patched automatically.`
        : guests.length ? 'Everything has a ring or is excluded with a reason.' : 'Rings decide when updates are applied.',
      link: '/rings',
    },
    {
      key: 'dry_run',
      title: 'Run a dry run',
      done: dryRuns.length > 0,
      detail: dryRuns.length ? 'A dry run has succeeded.'
        : 'A dry run checks the machine and shows exactly what a patch job would do, without changing anything.',
      link: candidate ? `/machines/${candidate.id}` : '/jobs',
    },
  ];
  const next = steps.find((s) => !s.done) ?? null;
  return { steps, complete: !next, next, noRing, dryRunCandidate: candidate ? { id: candidate.id, name: candidate.name } : null };
}
