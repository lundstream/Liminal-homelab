// Docker discovery: every container with its image name, tag and digest, and
// whether it belongs to a compose project.
import type { DockerApi } from '../transport/docker-api';
import type { DiscoveredItem } from './types';
import { digestFor, familiarName, parseImageRef } from '../lib/image-ref';

export interface ContainerSummary {
  Id: string;
  Names: string[];
  Image: string;
  ImageID: string;
  State: string;
  Status: string;
  Created: number;
  Labels: Record<string, string> | null;
}

export interface ImageInspect {
  Id: string;
  RepoTags: string[] | null;
  RepoDigests: string[] | null;
  Created: string;
  Config?: Record<string, unknown>;
}

export const SELF_LABEL = 'homelab.liminal.self';

export function composeInfo(labels: Record<string, string> | null) {
  const project = labels?.['com.docker.compose.project'];
  if (!project) return null;
  return {
    project,
    service: labels?.['com.docker.compose.service'] ?? '',
    workingDir: labels?.['com.docker.compose.project.working_dir'] ?? null,
    configFiles: (labels?.['com.docker.compose.project.config_files'] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

export async function listContainersWithImages(docker: DockerApi) {
  const list = await docker.json<ContainerSummary[]>('GET', '/containers/json?all=1');
  const images = new Map<string, ImageInspect | null>();
  for (const id of new Set(list.map((c) => c.ImageID))) {
    images.set(id, await docker.json<ImageInspect>('GET', `/images/${encodeURIComponent(id)}/json`).catch(() => null));
  }
  return { list, images };
}

export function containerItem(c: ContainerSummary, img: ImageInspect | null): DiscoveredItem {
  const name = (c.Names[0] ?? c.Id.slice(0, 12)).replace(/^\//, '');
  // When the tag was moved or removed, the API reports the image id; use a known tag then.
  const configured = c.Image.startsWith('sha256:') ? (img?.RepoTags?.[0] ?? c.Image) : c.Image;
  const ref = parseImageRef(configured);
  const labels = c.Labels ?? {};
  return {
    kind: 'container',
    externalId: name,
    name,
    data: {
      containerId: c.Id,
      state: c.State,
      status: c.Status,
      createdAt: new Date(c.Created * 1000).toISOString(),
      image: familiarName(ref),
      registry: ref.registry,
      repository: ref.repository,
      tag: ref.tag,
      imageId: c.ImageID,
      digest: digestFor(ref, img?.RepoDigests),
      imageCreated: img?.Created ?? null,
      compose: composeInfo(labels),
      self: labels[SELF_LABEL] === 'true',
    },
  };
}

export async function discoverDocker(docker: DockerApi): Promise<DiscoveredItem[]> {
  await docker.connect();
  const { list, images } = await listContainersWithImages(docker);
  return list.map((c) => containerItem(c, images.get(c.ImageID) ?? null));
}
