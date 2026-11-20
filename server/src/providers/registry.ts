import type { Provider, TargetInfo, TargetKind } from './types';
import { LinuxProvider } from './linux';
import { WindowsProvider } from './windows';
import { DockerProvider } from './docker';
import { ProxmoxProvider } from './proxmox';
import { FakeProvider } from './fake/provider';
import { FakeWorld } from './fake/world';

export interface ProviderRegistry {
  get(target: Pick<TargetInfo, 'kind' | 'address'>): Provider;
  /** Present when fakes are enabled (tests, dev with LIMINAL_DEV_FAKES=1). */
  readonly world: FakeWorld | null;
}

export function createProviderRegistry(opts: { fakes: 'off' | 'by-address' | 'always'; world?: FakeWorld }): ProviderRegistry {
  const real: Record<TargetKind, Provider> = {
    linux: new LinuxProvider(),
    windows: new WindowsProvider(),
    docker: new DockerProvider(),
    proxmox: new ProxmoxProvider(),
  };
  const world = opts.fakes === 'off' ? null : (opts.world ?? new FakeWorld());
  const fakes = world
    ? {
        linux: new FakeProvider('linux', world),
        windows: new FakeProvider('windows', world),
        docker: new FakeProvider('docker', world),
        proxmox: new FakeProvider('proxmox', world),
      }
    : null;
  return {
    world,
    get(target) {
      if (fakes && (opts.fakes === 'always' || target.address.startsWith('fake:'))) return fakes[target.kind];
      if (target.address.startsWith('fake:')) throw new Error('Fake targets are only available in development (LIMINAL_DEV_FAKES=1)');
      return real[target.kind];
    },
  };
}
