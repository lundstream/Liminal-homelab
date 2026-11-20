// The core executor: the core itself opens connections, for every zone whose
// executor is "core". It is the only place that turns a TargetRef into a
// provider call with decrypted credentials.
import type { AppContext } from '../context';
import type { ProviderRegistry } from '../providers/registry';
import type { Access, CollectLogsOptions, HealthCheckDef, JobIO, Provider, SafetyNet, StateOptions } from '../providers/types';
import { credentialForUse } from '../services/credentials';
import { loadKnown } from '../services/trust';
import { generateKeyPair } from '../lib/sshkeys';
import type { Executor, GeneratedKey, TargetRef } from './types';

type CoreDeps = Pick<AppContext, 'db' | 'box' | 'clock' | 'log'>;

export const CORE_EXECUTOR_ID = 'core';

export class CoreExecutor implements Executor {
  readonly id = CORE_EXECUTOR_ID;
  readonly label = 'core';

  constructor(private readonly deps: CoreDeps, private readonly providers: ProviderRegistry) {}

  private async open(ref: TargetRef): Promise<{ provider: Provider; access: Access }> {
    if (!ref.credentialId) {
      throw new Error('This target has no credential (it was moved to another zone, or its credential was); choose one in Targets');
    }
    const ctxRef = { targetId: ref.target.id, targetName: ref.target.name, zoneId: ref.zoneId };
    const access: Access = {
      target: ref.target,
      credential: await credentialForUse(this.deps, ref.credentialId, ctxRef),
      sshCredential: ref.sshCredentialId ? await credentialForUse(this.deps, ref.sshCredentialId, ctxRef) : undefined,
      known: await loadKnown(this.deps),
    };
    return { provider: this.providers.get(ref.target), access };
  }

  async testConnection(ref: TargetRef) {
    const { provider, access } = await this.open(ref);
    return provider.testConnection(access);
  }

  async discover(ref: TargetRef) {
    const { provider, access } = await this.open(ref);
    return provider.discover(access);
  }

  async getState(ref: TargetRef, opts: StateOptions) {
    const { provider, access } = await this.open(ref);
    return provider.getState(access, opts);
  }

  async collectLogs(ref: TargetRef, opts: CollectLogsOptions) {
    const { provider, access } = await this.open(ref);
    return provider.collectLogs(access, opts);
  }

  async prepareSafetyNet(ref: TargetRef, io: JobIO) {
    const { provider, access } = await this.open(ref);
    return provider.prepareSafetyNet(access, io);
  }

  async applyUpdates(ref: TargetRef, io: JobIO) {
    const { provider, access } = await this.open(ref);
    return provider.applyUpdates(access, io);
  }

  async healthCheck(ref: TargetRef, checks: HealthCheckDef[], io: JobIO) {
    const { provider, access } = await this.open(ref);
    return provider.healthCheck(access, checks, io);
  }

  async rollback(ref: TargetRef, net: SafetyNet, io: JobIO) {
    const { provider, access } = await this.open(ref);
    return provider.rollback(access, net, io);
  }

  async generateSshKey(comment: string): Promise<GeneratedKey> {
    // The core keeps secrets itself, so it hands the private key to the store.
    const pair = generateKeyPair(comment);
    return { keyType: 'ssh-ed25519', publicKey: pair.publicKey, fingerprint: pair.fingerprint, privateKey: pair.privateKey, holder: this.id };
  }
}
