// Container updates (item 8) through the Docker Engine API over SSH, and through
// `docker compose` on the host for compose-managed containers. The old container
// is kept (renamed) until the new one is healthy, so rollback restores exactly
// what ran before. Rollback does not undo data changes inside volumes.
import type { SshSession } from '../transport/ssh';
import { shq } from '../transport/ssh';
import { DockerApi } from '../transport/docker-api';
import type { ApplyResult, CheckLine, HealthCheckDef, HealthResult, JobIO, SafetyNet } from './types';
import { composeInfo, SELF_LABEL, type ContainerSummary, type ImageInspect } from './docker-inventory';
import { familiarName, parseImageRef } from '../lib/image-ref';
import { runRemoteChecks } from './health';
import { demuxDockerLogs } from './logs';

interface ContainerInspect {
  Id: string;
  Name: string;
  Image: string;
  Config: Record<string, unknown> & { Image: string; Labels?: Record<string, string> | null; Env?: string[] | null; Healthcheck?: unknown };
  HostConfig: Record<string, unknown>;
  NetworkSettings: { Networks: Record<string, { Aliases?: string[] | null; IPAMConfig?: unknown; Links?: unknown; NetworkID?: string }> };
  State: ContainerStateInfo;
  RestartCount?: number;
}

export interface ContainerStateInfo {
  Running: boolean;
  Status: string;
  ExitCode?: number;
  Error?: string;
  RestartCount?: number;
  Health?: { Status: string };
}

/** "running", or how it ended: "exited (exit code 3)" (item 19: "exited" alone said too little). */
export function runningDetail(st: ContainerStateInfo): string {
  if (st.Running) return st.Status;
  const code = typeof st.ExitCode === 'number' ? ` (exit code ${st.ExitCode})` : '';
  return `${st.Status}${code}${st.Error ? `: ${st.Error}` : ''}`;
}

const OLD_SUFFIX = '-liminal-old';

export async function findContainer(api: DockerApi, name: string): Promise<ContainerInspect | null> {
  try {
    return await api.json<ContainerInspect>('GET', `/containers/${encodeURIComponent(name)}/json`);
  } catch (err) {
    if (/\(404\)/.test((err as Error).message)) return null;
    throw err;
  }
}

/** Removes image defaults from the container config, so the new image's defaults apply. */
export function stripImageDefaults(config: ContainerInspect['Config'], oldImage: ImageInspect | null): Record<string, unknown> {
  const out: Record<string, unknown> = { ...config };
  const img = (oldImage?.Config ?? {}) as Record<string, unknown>;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const k of ['Cmd', 'Entrypoint', 'WorkingDir', 'User', 'Healthcheck', 'ExposedPorts', 'Volumes', 'StopSignal']) {
    if (k in out && same(out[k], img[k])) delete out[k];
  }
  const imgEnv = new Set((img.Env as string[] | undefined) ?? []);
  if (Array.isArray(out.Env)) out.Env = (out.Env as string[]).filter((e) => !imgEnv.has(e));
  const imgLabels = (img.Labels as Record<string, string> | undefined) ?? {};
  if (out.Labels && typeof out.Labels === 'object') {
    out.Labels = Object.fromEntries(Object.entries(out.Labels as Record<string, string>).filter(([k, v]) => imgLabels[k] !== v));
  }
  delete out.Image;
  delete out.Hostname; // the container id-based hostname; Docker sets it again
  return out;
}

export async function dockerPreflight(ssh: SshSession, api: DockerApi, io: JobIO, name: string): Promise<CheckLine[]> {
  const lines: CheckLine[] = [];
  await api.connect();
  const c = await findContainer(api, name);
  if (!c) return [{ name: 'Container', ok: false, detail: `No container named ${name}` }];
  lines.push({ name: 'Container', ok: true, detail: `${name} (${c.State.Status})` });
  const labels = c.Config.Labels ?? {};
  if (labels[SELF_LABEL] === 'true') {
    lines.push({ name: 'Not this app', ok: false, detail: 'This app never updates its own containers this way; it has its own update procedure' });
    return lines;
  }
  const ref = parseImageRef(c.Config.Image);
  const image = familiarName(ref);
  const oldImage = await api.json<ImageInspect>('GET', `/images/${encodeURIComponent(c.Image)}/json`).catch(() => null);
  const runningDigest = (oldImage?.RepoDigests ?? []).map((d) => parseImageRef(d)).find((d) => d.registry === ref.registry && d.repository === ref.repository)?.digest ?? null;
  let registryDigest: string | null = null;
  try {
    registryDigest = (await api.json<{ Descriptor: { digest: string } }>('GET', `/distribution/${encodeURIComponent(image)}/json`, undefined, { timeoutMs: 30_000 })).Descriptor.digest;
  } catch (err) {
    lines.push({ name: 'Registry', ok: false, detail: `Cannot read the current digest of ${image}: ${(err as Error).message}` });
    return lines;
  }
  io.memo.image = image;
  io.memo.runningDigest = runningDigest;
  io.memo.registryDigest = registryDigest;
  io.memo.updateAvailable = !!runningDigest && registryDigest !== runningDigest;
  lines.push({ name: 'Newer image', ok: true, detail: io.memo.updateAvailable ? `${image}: ${registryDigest?.slice(7, 19)} replaces ${runningDigest?.slice(7, 19)}` : `${image} is current` });
  const compose = composeInfo(labels);
  io.memo.compose = compose;
  if (compose) {
    const files = compose.configFiles.length ? compose.configFiles : [];
    const r = await ssh.exec(`sh -c ${shq(`docker compose version >/dev/null 2>&1 && echo compose=ok; for f in ${files.map(shq).join(' ')}; do [ -r "$f" ] || echo "missing=$f"; done`)}`, { timeoutMs: 30_000 });
    const missing = r.stdout.split('\n').filter((l) => l.startsWith('missing=')).map((l) => l.slice(8));
    lines.push({ name: 'Compose project', ok: /compose=ok/.test(r.stdout) && !missing.length, detail: missing.length ? `Compose files not readable: ${missing.join(', ')}` : /compose=ok/.test(r.stdout) ? `${compose.project}/${compose.service} in ${compose.workingDir}` : 'docker compose is not installed on the host' });
  }
  const df = await ssh.exec("df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 {print $4}'", { timeoutMs: 30_000 });
  const freeKb = Number(df.stdout.trim());
  if (freeKb) lines.push({ name: 'Free space for images', ok: freeKb > 2 * 1024 * 1024, detail: `${Math.round(freeKb / 1024)} MB free under /var/lib/docker, 2048 MB needed` });
  return lines;
}

/** The safety net for a container: its full configuration and the image it ran. */
export async function recordContainer(api: DockerApi, name: string): Promise<SafetyNet> {
  await api.connect();
  const c = await findContainer(api, name);
  if (!c) throw new Error(`No container named ${name}`);
  return {
    kind: 'image',
    description: `Recorded configuration of ${name} and its image ${c.Image.slice(7, 19)}`,
    ref: { name, imageId: c.Image, imageRef: c.Config.Image, inspect: c as unknown as Record<string, unknown> },
  };
}

async function pull(api: DockerApi, imageRef: string, io: JobIO) {
  const ref = parseImageRef(imageRef);
  const from = ref.registry === 'docker.io' ? ref.repository : `${ref.registry}/${ref.repository}`;
  await io.log(`Pulling ${familiarName(ref)}`);
  const res = await api.raw('POST', `/images/create?fromImage=${encodeURIComponent(from)}&tag=${encodeURIComponent(ref.tag ?? 'latest')}`, undefined, { timeoutMs: 30 * 60_000 });
  const text = res.body.toString('utf8');
  const error = text.split('\n').map((l) => {
    try {
      return (JSON.parse(l) as { error?: string }).error;
    } catch {
      return undefined;
    }
  }).find(Boolean);
  if (res.status >= 400 || error) throw new Error(`Pull failed: ${error ?? res.status}`);
}

async function createFrom(api: DockerApi, inspect: ContainerInspect, image: string, oldImage: ImageInspect | null, keepImageDefaults: boolean): Promise<string> {
  const name = inspect.Name.replace(/^\//, '');
  const config = keepImageDefaults ? { ...inspect.Config } : stripImageDefaults(inspect.Config, oldImage);
  const nets = Object.entries(inspect.NetworkSettings.Networks ?? {});
  const endpoint = (n: { Aliases?: string[] | null; IPAMConfig?: unknown; Links?: unknown }) => ({
    Aliases: (n.Aliases ?? []).filter((a) => !/^[0-9a-f]{12}$/.test(a)),
    IPAMConfig: n.IPAMConfig ?? undefined,
    Links: n.Links ?? undefined,
  });
  const body = {
    ...config,
    Image: image,
    HostConfig: inspect.HostConfig,
    NetworkingConfig: nets.length ? { EndpointsConfig: { [nets[0][0]]: endpoint(nets[0][1]) } } : undefined,
  };
  const created = await api.json<{ Id: string }>('POST', `/containers/create?name=${encodeURIComponent(name)}`, body);
  // Older API versions connect one network at create; attach the rest.
  for (const [net, cfg] of nets.slice(1)) {
    await api.json('POST', `/networks/${encodeURIComponent(net)}/connect`, { Container: created.Id, EndpointConfig: endpoint(cfg) });
  }
  return created.Id;
}

export async function updateContainer(ssh: SshSession, api: DockerApi, io: JobIO, net: SafetyNet): Promise<ApplyResult> {
  await api.connect();
  const inspect = net.ref.inspect as unknown as ContainerInspect;
  const name = String(net.ref.name);
  const compose = io.memo.compose as ReturnType<typeof composeInfo>;
  if (compose) {
    const files = compose.configFiles.map((f) => `-f ${shq(f)}`).join(' ');
    const base = `cd ${shq(compose.workingDir ?? '/')} && docker compose -p ${shq(compose.project)} ${files}`;
    await io.log(`Updating through compose project ${compose.project}, service ${compose.service}`);
    const r = await ssh.exec(`sh -c ${shq(`${base} pull ${shq(compose.service)} 2>&1 && ${base} up -d --no-deps ${shq(compose.service)} 2>&1`)}`, { timeoutMs: 30 * 60_000 });
    await io.log(r.stdout.trim().split('\n').slice(-15).join('\n'));
    if (r.code !== 0) throw new Error(`docker compose failed (exit ${r.code})`);
  } else {
    if (io.attempt === 1 || !io.memo.recreated) {
      await pull(api, inspect.Config.Image, io);
      const newImage = await api.json<ImageInspect>('GET', `/images/${encodeURIComponent(inspect.Config.Image)}/json`);
      if (newImage.Id === inspect.Image) return { changed: false, rebootRequired: false, summary: 'The pulled image is the one already running' };
      const oldImage = await api.json<ImageInspect>('GET', `/images/${encodeURIComponent(inspect.Image)}/json`).catch(() => null);
      const current = await findContainer(api, name);
      if (current && current.Id === inspect.Id) {
        await io.log(`Stopping ${name} and keeping it as ${name}${OLD_SUFFIX}`);
        await api.raw('POST', `/containers/${inspect.Id}/stop?t=30`, undefined, { timeoutMs: 90_000 });
        await api.json('POST', `/containers/${inspect.Id}/rename?name=${encodeURIComponent(name + OLD_SUFFIX)}`);
      }
      const id = await createFrom(api, inspect, inspect.Config.Image, oldImage, false);
      io.memo.newContainerId = id;
      io.memo.recreated = true;
      await io.saveMemo();
      await api.raw('POST', `/containers/${id}/start`);
      await io.log(`Started the new ${name} on ${newImage.Id.slice(7, 19)}`);
    }
  }
  return { changed: true, rebootRequired: false, summary: `${name} updated` };
}

export async function containerHealth(api: DockerApi, host: string, name: string, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult> {
  await api.connect();
  const c = await findContainer(api, name);
  const lines: CheckLine[] = [];
  if (!c) return { ok: false, checks: [{ name: 'Container', ok: false, detail: 'gone' }] };
  lines.push({ name: 'Running', ok: c.State.Running, detail: runningDetail(c.State) });
  if (!c.State.Running) {
    // The container's own last words usually say why it stopped.
    const last = await api.raw('GET', `/containers/${encodeURIComponent(name)}/logs?stdout=1&stderr=1&tail=5`, undefined, { timeoutMs: 20_000 })
      .then((r) => demuxDockerLogs(r.body).trim().split('\n').filter((l) => l.trim()).slice(-3).join(' | '))
      .catch(() => '');
    if (last) await io.log(`Last output of ${name}: ${last}`);
  }
  const restarts = c.RestartCount ?? c.State.RestartCount ?? 0;
  lines.push({ name: 'Not restarting', ok: restarts <= Number(io.memo.restartsBefore ?? 0) + 1, detail: `${restarts} restart(s)` });
  if (c.State.Health) {
    const st = c.State.Health.Status;
    lines.push({ name: 'Docker healthcheck', ok: st === 'healthy', detail: st });
  }
  const remote = await runRemoteChecks(host, checks.filter((x) => x.kind !== 'command'));
  lines.push(...remote.lines);
  return { ok: lines.every((l) => l.ok), checks: lines };
}

/** Puts the recorded container back: the kept old container, or a recreation from the recorded image. */
export async function restoreContainer(ssh: SshSession, api: DockerApi, io: JobIO, net: SafetyNet): Promise<void> {
  await api.connect();
  const inspect = net.ref.inspect as unknown as ContainerInspect;
  const name = String(net.ref.name);
  const oldImageId = String(net.ref.imageId);
  const compose = io.memo.compose as ReturnType<typeof composeInfo>;
  if (compose) {
    // Point the tag back at the recorded image, then let compose recreate the service.
    const ref = parseImageRef(String(net.ref.imageRef));
    const repo = ref.registry === 'docker.io' ? ref.repository.replace(/^library\//, '') : `${ref.registry}/${ref.repository}`;
    await api.raw('POST', `/images/${encodeURIComponent(oldImageId)}/tag?repo=${encodeURIComponent(repo)}&tag=${encodeURIComponent(ref.tag ?? 'latest')}`);
    const files = compose.configFiles.map((f) => `-f ${shq(f)}`).join(' ');
    const r = await ssh.exec(`sh -c ${shq(`cd ${shq(compose.workingDir ?? '/')} && docker compose -p ${shq(compose.project)} ${files} up -d --no-deps --pull never ${shq(compose.service)} 2>&1`)}`, { timeoutMs: 10 * 60_000 });
    if (r.code !== 0) throw new Error(`docker compose could not restore the service: ${r.stdout.trim().slice(-400)}`);
    await io.log(`Restored ${compose.service} on the recorded image ${oldImageId.slice(7, 19)}`);
    return;
  }
  const current = await findContainer(api, name);
  const kept = await findContainer(api, name + OLD_SUFFIX);
  if (current && current.Id !== inspect.Id) {
    await api.raw('POST', `/containers/${current.Id}/stop?t=10`, undefined, { timeoutMs: 60_000 });
    await api.raw('DELETE', `/containers/${current.Id}?force=1`);
  }
  if (kept) {
    await api.json('POST', `/containers/${kept.Id}/rename?name=${encodeURIComponent(name)}`);
    await api.raw('POST', `/containers/${kept.Id}/start`);
    await io.log(`Restored the original ${name}`);
  } else if (!current || current.Id !== inspect.Id) {
    const id = await createFrom(api, inspect, oldImageId, null, true);
    await api.raw('POST', `/containers/${id}/start`);
    await io.log(`Recreated ${name} from the recorded configuration and image ${oldImageId.slice(7, 19)}`);
  }
}

/** After a healthy update: remove the kept old container (its volumes stay). */
export async function finishContainer(api: DockerApi, name: string): Promise<void> {
  await api.connect();
  const kept = await findContainer(api, name + OLD_SUFFIX);
  if (kept) await api.raw('DELETE', `/containers/${kept.Id}`);
}

export { ContainerSummary };
