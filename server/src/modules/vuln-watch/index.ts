// The vulnerability watch (item 32): an optional module, off by default, that shows what is
// happening in the world (new CVEs by week and severity, and those known to be exploited) and
// what of it is unpatched here (the CVEs the core already knows on the owner's machines). It
// needs the internet, which the core does not: only from the addresses in its manifest, and only
// once the owner has confirmed each one as an endpoint on the module page.
import { ModuleRequestError, type ModuleApi, type ModuleDefinition, type ModuleManifest } from '../api';
import manifestJson from './manifest.json';
import { here, overviewCard, refresh, refreshing, sources, world } from './service';

const manifest = manifestJson as ModuleManifest;
/** How the module waits between requests; tests replace it with one that moves the fake clock. */
export const timing = { sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };

export const vulnWatch: ModuleDefinition = {
  manifest,
  register(api: ModuleApi) {
    const deps = { api, sleep: (ms: number) => timing.sleep(ms) };
    api.page({ path: '', title: 'Vulnerability watch', nav: true, group: 'machines' });

    api.route({ method: 'GET', path: '/world', handler: async () => world(api) });
    api.route({ method: 'GET', path: '/here', handler: async () => here(api) });
    api.route({
      method: 'GET', path: '/sources',
      handler: async () => ({ sources: await sources(api, manifest.network ?? []), refreshing: refreshing() }),
    });
    // "Fetch now": one bounded round in the background; the page follows the sources' state.
    api.route({
      method: 'POST', path: '/refresh',
      handler: async () => {
        const confirmed = await Promise.all((manifest.network ?? []).map((n) => api.http.endpoint(n.name)));
        if (!confirmed.some(Boolean)) throw new ModuleRequestError(400, 'Confirm at least one source first');
        void refresh(deps).catch((err: Error) => api.log.warn('vulnerability watch: fetch now failed', { error: err.message }));
        return { started: true };
      },
    });

    api.background({ name: 'fetch', intervalMs: 30 * 60_000, run: async () => { await refresh(deps); } });
    api.overviewCard(() => overviewCard(api));
  },
};

export type { ModuleApi };
