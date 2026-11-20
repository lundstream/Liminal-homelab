// Docker state: for each container, the digest it runs versus the digest the
// registry currently serves for the same tag, plus image age. The registry is
// asked through the Docker daemon (GET /distribution/{ref}/json), so the host's
// own registry credentials apply and Liminal needs no registry client.
import type { DockerApi } from '../transport/docker-api';
import type { ContainerState, PendingUpdate, TargetState } from './types';
import { containerItem, listContainersWithImages } from './docker-inventory';
import { Semaphore } from '../lib/semaphore';

interface DistributionInspect {
  Descriptor: { digest: string; mediaType: string; size: number };
}

export function containerUpdates(containers: ContainerState[]): PendingUpdate[] {
  return containers
    .filter((c) => c.updateAvailable && !c.self)
    .map((c) => ({
      name: c.name,
      currentVersion: c.runningDigest,
      newVersion: c.registryDigest,
      security: false,
      severity: null,
      title: `${c.image}:${c.tag} has a newer image`,
    }));
}

export async function collectDockerState(docker: DockerApi, opts: { checkRegistries: boolean; previous: TargetState | null }, now: Date): Promise<TargetState> {
  await docker.connect();
  const { list, images } = await listContainersWithImages(docker);
  const prev = new Map((opts.previous?.containers ?? []).map((c) => [c.name, c]));
  const slots = new Semaphore(3);
  const warnings: string[] = [];

  const containers = await Promise.all(list.map((c) => slots.run(async (): Promise<ContainerState> => {
    const item = containerItem(c, images.get(c.ImageID) ?? null);
    const d = item.data as Record<string, unknown>;
    const image = String(d.image);
    const tag = String(d.tag ?? 'latest');
    const repoRef = image.replace(/:[^:/]+$/, '');
    const runningDigest = (d.digest as string | null) ?? null;
    const imageCreated = (d.imageCreated as string | null) ?? null;
    const base: ContainerState = {
      name: item.name,
      image: repoRef,
      tag,
      runningDigest,
      registryDigest: null,
      updateAvailable: null,
      imageCreated,
      imageAgeDays: imageCreated ? Math.floor((now.getTime() - new Date(imageCreated).getTime()) / 86400_000) : null,
      compose: (d.compose as ContainerState['compose']) ?? null,
      self: !!d.self,
    };
    if (!runningDigest) return { ...base, error: 'Built locally or pulled by id: no registry digest to compare' };

    const before = prev.get(item.name);
    if (!opts.checkRegistries) {
      // Reuse the last registry answer for the same running image.
      if (before && before.runningDigest === runningDigest && before.registryDigest) {
        return { ...base, registryDigest: before.registryDigest, updateAvailable: before.registryDigest !== runningDigest };
      }
      if (before && before.runningDigest !== runningDigest) {
        // The container was updated since the last check: unknown until the next registry check.
        return base;
      }
    }
    try {
      const dist = await docker.json<DistributionInspect>('GET', `/distribution/${encodeURIComponent(image)}/json`, undefined, { timeoutMs: 30_000 });
      const registryDigest = dist.Descriptor.digest;
      return { ...base, registryDigest, updateAvailable: registryDigest !== runningDigest };
    } catch (err) {
      return { ...base, error: `Registry check failed: ${(err as Error).message}` };
    }
  })));

  const failed = containers.filter((c) => c.error?.startsWith('Registry check failed')).length;
  if (failed) warnings.push(`${failed} registry check${failed > 1 ? 's' : ''} failed (private registry, rate limit or network)`);
  return {
    collectedAt: now.toISOString(),
    reachable: true,
    packageManager: null,
    pendingUpdates: containerUpdates(containers),
    rebootRequired: null,
    containers,
    warnings,
    registryCheckedAt: opts.checkRegistries ? now.toISOString() : (opts.previous?.registryCheckedAt ?? null),
  };
}
