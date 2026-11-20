// Docker image references: "nginx", "nginx:1.27", "ghcr.io/org/app:stable",
// "localhost:5000/app@sha256:...". Normalised the way Docker does it.

export interface ImageRef {
  registry: string;
  /** Full repository path within the registry ("library/nginx"). */
  repository: string;
  tag: string | null;
  digest: string | null;
}

export function parseImageRef(ref: string): ImageRef {
  let rest = ref.trim();
  let digest: string | null = null;
  const at = rest.indexOf('@');
  if (at >= 0) {
    digest = rest.slice(at + 1);
    rest = rest.slice(0, at);
  }
  let tag: string | null = null;
  const lastSlash = rest.lastIndexOf('/');
  const lastColon = rest.lastIndexOf(':');
  if (lastColon > lastSlash) {
    tag = rest.slice(lastColon + 1);
    rest = rest.slice(0, lastColon);
  }
  const parts = rest.split('/');
  let registry = 'docker.io';
  if (parts.length > 1 && (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost')) {
    registry = parts.shift()!;
  }
  if (registry === 'index.docker.io' || registry === 'registry-1.docker.io') registry = 'docker.io';
  let repository = parts.join('/');
  if (registry === 'docker.io' && !repository.includes('/')) repository = `library/${repository}`;
  if (!tag && !digest) tag = 'latest';
  return { registry, repository, tag, digest };
}

/** The short form people write: "nginx:1.27", "ghcr.io/org/app:stable". */
export function familiarName(r: ImageRef, withTag = true): string {
  let name = r.repository;
  if (r.registry === 'docker.io') {
    if (name.startsWith('library/')) name = name.slice('library/'.length);
  } else {
    name = `${r.registry}/${name}`;
  }
  return withTag && r.tag ? `${name}:${r.tag}` : name;
}

/** True when two references name the same repository (ignoring tag and digest). */
export function sameRepository(a: ImageRef, b: ImageRef): boolean {
  return a.registry === b.registry && a.repository === b.repository;
}

/**
 * Picks the digest of `ref`'s repository from an image's RepoDigests list
 * (entries like "nginx@sha256:..."). Null for locally built images.
 */
export function digestFor(ref: ImageRef, repoDigests: string[] | null | undefined): string | null {
  for (const entry of repoDigests ?? []) {
    const parsed = parseImageRef(entry);
    if (sameRepository(parsed, ref) && parsed.digest) return parsed.digest;
  }
  return null;
}
