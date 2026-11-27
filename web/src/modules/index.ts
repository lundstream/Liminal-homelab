// UI pages of the modules shipped with the app (item 15), by module id and page
// path (the path a module registers on the server with api.page). A page shows
// only while its module is loaded; otherwise the route says so.
import type { ComponentType } from 'react';
import { LogAnalysisPage } from './log-analysis/LogAnalysisPage';
import { SoftwarePage } from './software/SoftwarePage';
import { VulnWatchPage } from './vuln-watch/VulnWatchPage';
import { ReportsPage } from './reports/ReportsPage';
import { OutsideStatusPage } from './outside-status/OutsideStatusPage';

export interface ModulePageProps {
  moduleId: string;
  /** The rest of the URL below /m/<id>/<page>. */
  rest: string;
}

export const MODULE_PAGES: Record<string, Record<string, ComponentType<ModulePageProps>>> = {
  'log-analysis': { '': LogAnalysisPage },
  software: { '': SoftwarePage },
  'vuln-watch': { '': VulnWatchPage },
  reports: { '': ReportsPage },
  'outside-status': { '': OutsideStatusPage },
};
