// Proxmox node state over SSH: pending packages (apt), running versus newest
// installed kernel, PVE version, root filesystem (ZFS or not), and whether a new
// PVE major version is offered (reported, never installed).
import type { ProxmoxNodeState, TargetState } from './types';
import { buildLinuxState } from './linux-state';
import { lifecycleFor } from '../lib/eol';
import { compareVersions } from '../lib/version';

export function buildProxmoxState(raw: string, now: Date): TargetState {
  const { state, extra } = buildLinuxState(raw, now);
  const pveVersion = extra.pveVersion ?? '';
  const pveMajor = Number(pveVersion.split('.')[0]) || 0;
  const rootType = extra.rootFs?.type ?? 'unknown';
  const candidate = extra.pveCandidate?.candidate ?? null;
  const candMajor = candidate ? Number(candidate.split('.')[0]) || 0 : 0;
  const proxmox: ProxmoxNodeState = {
    node: extra.hostname,
    pveVersion,
    pveMajor,
    runningKernel: extra.runningKernel,
    newestKernel: extra.newestKernel,
    kernelUpgradePending: !!(extra.newestKernel && compareVersions(extra.newestKernel, extra.runningKernel) > 0),
    rootFsType: rootType,
    rootIsZfs: rootType === 'zfs',
    rootSource: extra.rootFs?.source ?? '',
    majorUpgradeAvailable: candMajor > pveMajor && pveMajor > 0 ? candidate : null,
    removals: extra.removals,
  };
  if (!pveVersion) state.warnings.push('pveversion not found: is this a Proxmox VE node?');
  if (proxmox.majorUpgradeAvailable) {
    state.warnings.push(`Proxmox VE ${proxmox.majorUpgradeAvailable} is offered: major upgrades are never performed automatically`);
  }
  if (state.os) {
    state.os.name = pveVersion ? `Proxmox VE ${pveVersion} (${state.os.name})` : state.os.name;
    const pveEol = pveMajor ? lifecycleFor('proxmox-ve', String(pveMajor), now) : null;
    if (pveEol) state.os.eol = pveEol;
  }
  return { ...state, proxmox };
}
