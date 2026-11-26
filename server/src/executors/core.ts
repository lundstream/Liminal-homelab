// The core executor: the core itself opens connections, for every zone whose
// executor is "core". It is the only place that turns a TargetRef into a
// provider call with decrypted credentials.
import type { AppContext } from '../context';
import type { ProviderRegistry } from '../providers/registry';
import type {
  Access, CollectLogsOptions, HealthCheckDef, HypervisorOps, JobIO, Provider, ReadinessOptions, SafetyNet, StateOptions, TargetAction,
} from '../providers/types';
import { credentialForUse } from '../services/credentials';
import { loadKnown } from '../services/trust';
import { generateKeyPair } from '../lib/sshkeys';
import { readStoredFile } from '../lib/filestore';
import type { Executor, GeneratedKey, TargetRef } from './types';

type CoreDeps = Pick<AppContext, 'db' | 'box' | 'clock' | 'log' | 'cfg'>;

export const CORE_EXECUTOR_ID = 'core';

export class CoreExecutor implements Executor {
  readonly id = CORE_EXECUTOR_ID;
  readonly label = 'core';

  constructor(private readonly deps: CoreDeps, private readonly providers: ProviderRegistry) {}

  private async access(ref: TargetRef): Promise<Access> {
    if (!ref.credentialId) {
      throw new Error('This target has no credential (it was moved to another zone, or its credential was); choose one in Targets');
    }
    const ctxRef = { targetId: ref.target.id, targetName: ref.target.name, zoneId: ref.zoneId };
    return {
      target: ref.target,
      credential: await credentialForUse(this.deps, ref.credentialId, ctxRef),
      sshCredential: ref.sshCredentialId ? await credentialForUse(this.deps, ref.sshCredentialId, ctxRef) : undefined,
      known: await loadKnown(this.deps),
    };
  }

  /** Hypervisor operations for a Proxmox target, with that target's own credentials and zone. */
  private async hypervisorOps(hv: TargetRef): Promise<HypervisorOps> {
    const provider = this.providers.get(hv.target);
    if (!provider.hypervisorOps) throw new Error(`${hv.target.name} is not a hypervisor`);
    return provider.hypervisorOps(await this.access(hv));
  }

  private async open(ref: TargetRef): Promise<{ provider: Provider; access: Access }> {
    const access = await this.access(ref);
    if (ref.guest) {
      access.guest = {
        hypervisorTargetId: ref.guest.hypervisor.target.id,
        node: ref.guest.node,
        vmid: ref.guest.vmid,
        type: ref.guest.type,
        ops: await this.hypervisorOps(ref.guest.hypervisor),
      };
    }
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

  async preflight(ref: TargetRef, io: JobIO) {
    const { provider, access } = await this.open(ref);
    return provider.preflight(access, io);
  }

  async readiness(ref: TargetRef, opts: ReadinessOptions) {
    const { provider, access } = await this.open(ref);
    return provider.readiness(access, opts);
  }

  async reboot(ref: TargetRef, io: JobIO) {
    const { provider, access } = await this.open(ref);
    return provider.reboot(access, io);
  }

  async probe(ref: TargetRef) {
    const { provider, access } = await this.open(ref);
    return provider.probe(access);
  }

  async inspectAction(ref: TargetRef, action: TargetAction, io: JobIO) {
    const { provider, access } = await this.open(ref);
    if (!provider.inspectAction) throw new Error(`${ref.target.kind} targets do not run scripts or installs`);
    return provider.inspectAction(access, action, io);
  }

  async runAction(ref: TargetRef, action: TargetAction, io: JobIO) {
    const { provider, access } = await this.open(ref);
    if (!provider.runAction) throw new Error(`${ref.target.kind} targets do not run scripts or installs`);
    // Uploaded files stay where this executor keeps them, checked against their checksum when read.
    return provider.runAction(access, action, io, { read: (f) => readStoredFile(this.deps.cfg.dataDir, f) });
  }

  async maintenance(ref: TargetRef, action: string, args: Record<string, unknown>, io?: JobIO) {
    const { provider, access } = await this.open(ref);
    if (!provider.maintenance) throw new Error(`${ref.target.kind} targets have no "${action}" action`);
    return provider.maintenance(access, action, args, io);
  }

  async deleteSnapshot(hypervisor: TargetRef, node: string, type: 'qemu' | 'lxc', vmid: number, name: string) {
    const ops = await this.hypervisorOps(hypervisor);
    await ops.deleteSnapshot(node, type, vmid, name);
  }

  async generateSshKey(comment: string): Promise<GeneratedKey> {
    // The core keeps secrets itself, so it hands the private key to the store.
    const pair = generateKeyPair(comment);
    return { keyType: 'ssh-ed25519', publicKey: pair.publicKey, fingerprint: pair.fingerprint, privateKey: pair.privateKey, holder: this.id };
  }
}
