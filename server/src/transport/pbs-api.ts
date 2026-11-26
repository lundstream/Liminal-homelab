// Item 39: Proxmox Backup Server's API, read only. The same /api2/json and certificate pinning as
// Proxmox VE (proxmox-api.ts), with PBS's token header. The client returned has a get and nothing
// else, so no code path in the app can change, prune or delete anything on a backup server.
import { ProxmoxApi } from './proxmox-api';

export interface PbsClientOptions { host: string; port: number; tokenId: string; tokenSecret: string; tlsFingerprint: string | null; timeoutMs?: number }

export function pbsClient(o: PbsClientOptions): { get<T>(path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> } {
  const api = new ProxmoxApi({ ...o, product: 'pbs', confirmWhere: 'Settings, Backups' });
  return { get: <T,>(path: string, params?: Record<string, string | number | boolean | undefined>) => api.get<T>(path, params) };
}
