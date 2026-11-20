// An in-memory homelab for tests and UI development. Every real provider has a
// fake twin here; behaviour is scripted per host (unreachable, bad auth, failing
// health check after an update, storage without snapshots, ...).
import type { TargetKind } from '../types';

export interface FakeHost {
  name: string;
  kind: TargetKind;
  reachable: boolean;
  authOk: boolean;
  hostKey: string;
  tlsFingerprint: string;
  /** Simulated facts reported by the connection test. */
  facts: Record<string, string | number | boolean | null>;
  /** Missing permissions make the connection test fail at the permission stage. */
  missingPrivileges: string[];
}

export class FakeWorld {
  readonly hosts = new Map<string, FakeHost>();
  /** Every provider call, in order, for assertions: "kind:method:host[:detail]". */
  readonly calls: string[] = [];

  host(name: string, kind: TargetKind = 'linux'): FakeHost {
    let h = this.hosts.get(name);
    if (!h) {
      h = {
        name,
        kind,
        reachable: name !== 'unreachable',
        authOk: name !== 'badauth',
        hostKey: `SHA256:fake-${name}`,
        tlsFingerprint: `FA:KE:${name.toUpperCase()}`,
        facts: {},
        missingPrivileges: [],
      };
      this.hosts.set(name, h);
    }
    return h;
  }

  record(entry: string) {
    this.calls.push(entry);
  }
}

export function fakeName(address: string): string {
  return address.replace(/^fake:/, '').trim().toLowerCase();
}
