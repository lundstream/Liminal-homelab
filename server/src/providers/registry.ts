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

/**
 * `demo` (item 44, D-206): every target is a fake one and no real provider exists in the process,
 * so nothing in the demo can reach a real machine through a provider.
 */
export function createProviderRegistry(opts: { fakes: 'off' | 'by-address' | 'always' | 'demo'; world?: FakeWorld }): ProviderRegistry {
  const real: Record<TargetKind, Provider> | null = opts.fakes === 'demo' ? null : {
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
      if (fakes && (opts.fakes === 'always' || opts.fakes === 'demo' || target.address.startsWith('fake:'))) return fakes[target.kind];
      if (target.address.startsWith('fake:')) throw new Error('Fake targets are only available in development (LIMINAL_DEV_FAKES=1)');
      if (!real) throw new Error('The demo has no real providers');
      return real[target.kind];
    },
  };
}
