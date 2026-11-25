// A second executor for tests (item 17c): it answers every call itself and
// records what it was asked, so a test can prove core logic reaches targets only
// through the zone's executor and never hands an executor secret material.
import type { Executor, GeneratedKey, TargetRef } from '../executors/types';
import type { ConnectionTest, DiscoveryResult } from '../providers/types';
import { NotImplementedYet } from '../providers/types';

export class RecordingExecutor implements Executor {
  readonly label = 'recording test executor';
  readonly calls: Array<{ method: string; ref: TargetRef | null }> = [];

  constructor(readonly id = 'recorder') {}

  private note(method: string, ref: TargetRef | null) {
    // Deep copy, so later mutation cannot hide what was passed.
    this.calls.push({ method, ref: ref ? JSON.parse(JSON.stringify(ref)) : null });
  }

  async testConnection(ref: TargetRef): Promise<ConnectionTest> {
    this.note('testConnection', ref);
    return { ok: true, message: `answered by ${this.id}`, checks: [{ name: 'Recorder', ok: true, detail: 'ok' }], facts: { executor: this.id } };
  }

  async discover(ref: TargetRef): Promise<DiscoveryResult> {
    this.note('discover', ref);
    return { items: [{ kind: 'container', externalId: 'from-recorder', name: 'from-recorder', data: { image: 'x:1' } }] };
  }

  async getState(ref: TargetRef): Promise<never> {
    this.note('getState', ref);
    throw new NotImplementedYet('recorder getState');
  }
  async collectLogs(ref: TargetRef): Promise<never> {
    this.note('collectLogs', ref);
    throw new NotImplementedYet('recorder collectLogs');
  }
  async prepareSafetyNet(ref: TargetRef): Promise<never> {
    this.note('prepareSafetyNet', ref);
    throw new NotImplementedYet('recorder prepareSafetyNet');
  }
  async applyUpdates(ref: TargetRef): Promise<never> {
    this.note('applyUpdates', ref);
    throw new NotImplementedYet('recorder applyUpdates');
  }
  async healthCheck(ref: TargetRef): Promise<never> {
    this.note('healthCheck', ref);
    throw new NotImplementedYet('recorder healthCheck');
  }
  async rollback(ref: TargetRef): Promise<never> {
    this.note('rollback', ref);
    throw new NotImplementedYet('recorder rollback');
  }

  async preflight(ref: TargetRef): Promise<never> {
    this.note('preflight', ref);
    throw new NotImplementedYet('recorder preflight');
  }
  async readiness(ref: TargetRef): Promise<never> {
    this.note('readiness', ref);
    throw new NotImplementedYet('recorder readiness');
  }
  async reboot(ref: TargetRef): Promise<never> {
    this.note('reboot', ref);
    throw new NotImplementedYet('recorder reboot');
  }
  async probe(ref: TargetRef) {
    this.note('probe', ref);
    return { up: true, uptimeSeconds: 100 };
  }
  async inspectAction(ref: TargetRef): Promise<never> {
    this.note('inspectAction', ref);
    throw new NotImplementedYet('recorder inspectAction');
  }
  async runAction(ref: TargetRef): Promise<never> {
    this.note('runAction', ref);
    throw new NotImplementedYet('recorder runAction');
  }
  async maintenance(ref: TargetRef): Promise<never> {
    this.note('maintenance', ref);
    throw new NotImplementedYet('recorder maintenance');
  }
  async deleteSnapshot(ref: TargetRef): Promise<void> {
    this.note('deleteSnapshot', ref);
  }

  async generateSshKey(comment: string): Promise<GeneratedKey> {
    this.note('generateSshKey', null);
    // A remote executor keeps the private half: the core only gets the public part.
    return { keyType: 'ssh-ed25519', publicKey: `ssh-ed25519 AAAArecorder ${comment}`, fingerprint: 'SHA256:recorder', privateKey: null, holder: this.id };
  }
}
