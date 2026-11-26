// Outside services (item 40): an optional module, off by default, that shows whether services
// outside the home are up, as a section of the Status page and the wall view. It needs the
// internet: only the addresses in its manifest and those the owner adds, and only once the owner
// has confirmed each one as an endpoint on the module's page.
import { ModuleRequestError, type ModuleApi, type ModuleDefinition, type ModuleManifest } from '../api';
import manifestJson from './manifest.json';
import { checkAddress, checkAll, overview, section } from './service';

const manifest = manifestJson as ModuleManifest;

export const outsideStatus: ModuleDefinition = {
  manifest,
  register(api: ModuleApi) {
    api.page({ path: '', title: 'Outside services', nav: false });
    api.route({ method: 'GET', path: '/overview', handler: async () => overview(api, manifest) });

    // A service of the owner's choosing, in Statuspage's format: stored here; nothing is fetched
    // until the page has confirmed its address as an endpoint (the core's route, audited).
    api.route({
      method: 'POST', path: '/services',
      schema: { body: { type: 'object', required: ['name', 'url'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 40 }, url: { type: 'string', maxLength: 300 } } } },
      handler: async (req) => {
        const body = req.body as { name: string; url: string };
        const name = body.name.replace(/\s+/g, ' ').trim();
        if (!name) throw new ModuleRequestError(400, 'Give the service a name');
        let url: string;
        try {
          url = checkAddress(body.url);
        } catch (err) {
          throw new ModuleRequestError(400, (err as Error).message);
        }
        const existing = await api.store.find<{ endpoint: string; url: string }>('services');
        if (existing.length >= 20) throw new ModuleRequestError(400, 'At most 20 services of your own');
        if (existing.some((r) => r.data.url === url) || (manifest.network ?? []).some((n) => n.url === url)) throw new ModuleRequestError(400, 'That address is already in the list');
        const base = `custom_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'service'}`;
        let endpoint = base;
        for (let i = 2; existing.some((r) => r.data.endpoint === endpoint); i++) endpoint = `${base}_${i}`;
        await api.store.put('services', { endpoint, name, url }, { key: endpoint });
        await api.audit('service_add', { endpoint, name, url }, req.userId);
        return { endpoint, url };
      },
    });
    api.route({
      method: 'DELETE', path: '/services/:endpoint',
      handler: async (req) => {
        const endpoint = req.params.endpoint;
        if (!/^custom_[a-z0-9_]{1,30}$/.test(endpoint)) throw new ModuleRequestError(400, 'Only a service you added can be removed');
        await api.store.remove('services', { key: endpoint });
        await api.store.remove('results', { key: endpoint });
        await api.audit('service_remove', { endpoint }, req.userId);
        return { ok: true };
      },
    });
    api.route({
      method: 'POST', path: '/refresh',
      handler: async () => {
        void checkAll(api, manifest).catch((err: Error) => api.log.warn('outside services: check failed', { error: err.message }));
        return { started: true };
      },
    });

    api.background({ name: 'check', intervalMs: 10 * 60_000, run: async () => checkAll(api, manifest) });
    api.statusSection(() => section(api, manifest));
  },
};
