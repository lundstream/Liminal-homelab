// What the server says about modules: manifests, which are loaded, their pages.
import { useApi } from '../hooks';

export type ModulePermission = 'targets.read' | 'targets.collectLogs' | 'targets.state' | 'findings.write' | 'jobs.run' | 'events.emit' | 'mail.weekly' | 'net.endpoints' | 'ui.overview' | 'targets.act' | 'files.store' | 'findings.read' | 'findings.rate' | 'llm.use' | 'summary.read' | 'mail.send' | 'ui.status' | 'updates.read' | 'updates.annotate';

export interface ModuleInfo {
  manifest: {
    id: string;
    name: string;
    version: string;
    type: string;
    description: string;
    apiVersion: number;
    permissions: ModulePermission[];
    license: string;
    network?: Array<{ name: string; url: string; purpose: string; key?: string }>;
  };
  enabled: boolean;
  active: boolean;
  entitled: boolean;
  problem: string | null;
  restartNeeded: boolean;
  pages: Array<{ path: string; title: string; nav?: boolean; group?: 'overview' | 'machines' | 'patching' }>;
}

export const PERMISSION_TEXT: Record<ModulePermission, string> = {
  'targets.read': 'See the list of targets (names, kinds, addresses; never credentials)',
  'targets.collectLogs': 'Collect logs from targets, through the same connection and zone rules as patching',
  'targets.state': 'Read what was collected about a target: system, uptime, pending updates',
  'findings.write': 'Report findings on the Findings page, acknowledged the same way as the others',
  'jobs.run': 'Run jobs, shown in the job history like any other',
  'events.emit': 'Raise notifications (in the app, and by mail when they ask for it)',
  'mail.weekly': 'Add a section to the weekly mail',
  'net.endpoints': 'Send data to addresses you configure for it (and nowhere else)',
  'ui.overview': 'Show one card on the overview',
  'ui.status': 'Show a section on the Status page and its wall view',
  'targets.act': 'Install and remove software on targets as root or SYSTEM, always through the schedules and the dry run first, with the safety net, health check and rollback (without a net only when you approved that, or switched it off)',
  'files.store': 'Accept uploaded files (zip packages), stored by the app with their checksum; a size limit applies',
  'findings.read': 'Read the findings the app already has (CVE or update, package, which machine, severity, fix); read only',
  'findings.rate': 'Attach a public rating (severity, score, one line, and who rated it) to the CVEs the app already knows; the scanner\'s own rating is kept',
  'updates.read': 'Read the pending updates of your Linux and Windows machines, with their OS release and source packages',
  'updates.annotate': 'Say which CVEs each pending update fixes and which of them are known to be exploited, naming the source and when it was fetched',
  'llm.use': 'Use the language model set in Settings, Language model (the app sends the request and holds the key)',
  'summary.read': 'Read what happened in a period and what waits for you, as the weekly mail does',
  'mail.send': 'Send mail to the recipients in Settings, Mail',
};

export function useModules() {
  return useApi<{ modules: ModuleInfo[]; canRestart: boolean }>('/api/v1/modules');
}
