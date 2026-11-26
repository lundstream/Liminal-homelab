// The modules shipped with the app (item 15). Each is a folder next to this file
// with a manifest.json and an index.ts; it is listed here so the server bundle
// includes it. Listing a module does not enable it: the owner does, in Settings.
import type { ModuleDefinition } from './api';
import { logAnalysis } from './log-analysis';
import { software } from './software';
import { vulnWatch } from './vuln-watch';
import { reports } from './reports';
import { outsideStatus } from './outside-status';

export const BUILTIN_MODULES: ModuleDefinition[] = [logAnalysis, software, vulnWatch, reports, outsideStatus];
