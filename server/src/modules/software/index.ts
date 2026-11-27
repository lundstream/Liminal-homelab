// Software installation (item 16.3 and 16.4), the second module. It keeps a list of
// packages with versions that never change, and hands them to the core as an action
// source: the core schedules them, shows the machines, runs a dry run first and runs
// every install inside its safety chain. This module never touches a target, a file
// on disk or the network; it imports only the module API (boundary test).
import crypto from 'node:crypto';
import { ModuleRequestError, type ModuleApi, type ModuleDefinition, type ModuleManifest } from '../api';
import manifestJson from './manifest.json';
import { checkSpec, cleanName, detailOf, opsOf, SOURCES, type PackageRecord, type Source, type Spec, type VersionRecord } from './packages';

const manifest = manifestJson as ModuleManifest;
const uuid = { type: 'string', pattern: '^[0-9a-f-]{36}$' };

async function packages(api: ModuleApi, includeArchived: boolean) {
  const pkgs = (await api.store.find<PackageRecord>('packages', { order: 'asc' })).map((r) => r.data).filter((p) => includeArchived || !p.archived);
  const versions = (await api.store.find<VersionRecord>('versions', { order: 'asc' })).map((r) => r.data);
  return pkgs.map((p) => ({
    ...p,
    versions: versions.filter((v) => v.packageId === p.id).sort((a, b) => b.version - a.version),
  }));
}

async function getPackage(api: ModuleApi, id: string): Promise<PackageRecord> {
  const r = await api.store.get<PackageRecord>('packages', id);
  if (!r) throw new ModuleRequestError(404, 'No such package');
  return r.data;
}

/** Fills in what the core knows about an uploaded zip; refuses anything that is not one. */
async function completeSpec(api: ModuleApi, spec: Spec): Promise<Spec> {
  if (spec.source !== 'zip') return spec;
  const f = await api.files.info(spec.fileId);
  if (!f) throw new ModuleRequestError(400, 'The uploaded file was not found; upload it again');
  if (!f.isZip || !/\.zip$/i.test(f.name)) throw new ModuleRequestError(400, `${f.name} is not a zip archive`);
  return { ...spec, fileName: f.name, sha256: f.sha256, size: f.size };
}

async function addVersion(api: ModuleApi, p: PackageRecord, spec: Spec, note: string, userId: string): Promise<VersionRecord> {
  const existing = await api.store.find<VersionRecord>('versions', { where: { packageId: p.id } });
  const version = Math.max(0, ...existing.map((r) => r.data.version)) + 1;
  const rec: VersionRecord = { packageId: p.id, version, note: note.trim().slice(0, 300), spec, createdAt: api.now().toISOString(), createdBy: userId };
  // Keyed by package and version: a saved version is never replaced (the next number is always new).
  await api.store.put('versions', rec, { key: `${p.id}:${version}` });
  await api.audit('version', { package: p.name, version, source: p.source, spec: { ...spec } }, userId);
  return rec;
}

export const software: ModuleDefinition = {
  manifest,
  register(api: ModuleApi) {
    api.migrations([{
      id: '001-indexes',
      async up(m) {
        await m.index('versions', 'packageId');
      },
    }]);

    api.page({ path: '', title: 'Software', nav: true, group: 'patching' });

    api.actionSource({
      name: 'package',
      title: 'Software package',
      async list() {
        return (await packages(api, false)).filter((p) => p.versions.length).map((p) => ({
          id: p.id, name: p.name, description: p.description, platform: p.platform, ops: opsOf(p.versions[0].spec),
          versions: p.versions.map((v) => ({ version: v.version, label: `v${v.version}${v.note ? `: ${v.note}` : ''}`, createdAt: new Date(v.createdAt) })),
        }));
      },
      async get(itemId, version) {
        const p = await api.store.get<PackageRecord>('packages', itemId);
        const v = await api.store.get<VersionRecord>('versions', `${itemId}:${version}`);
        return p && v ? detailOf(p.data, v.data) : null;
      },
    });

    api.route({
      method: 'GET', path: '/packages',
      schema: { querystring: { type: 'object', properties: { archived: { type: 'string', enum: ['0', '1'] } } } },
      async handler(req) {
        return { packages: await packages(api, req.query.archived === '1'), sources: SOURCES };
      },
    });

    api.route({
      method: 'POST', path: '/packages',
      schema: {
        body: {
          type: 'object', required: ['name', 'source', 'spec'], additionalProperties: false,
          properties: {
            name: { type: 'string', maxLength: 80 }, description: { type: 'string', maxLength: 1000 },
            source: { type: 'string', enum: ['system', 'script', 'zip', 'winget'] }, spec: { type: 'object' }, note: { type: 'string', maxLength: 300 },
          },
        },
      },
      async handler(req) {
        const b = req.body as { name: string; description?: string; source: Source; spec: Record<string, unknown>; note?: string };
        const name = cleanName(b.name);
        const all = await packages(api, true);
        if (all.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new ModuleRequestError(409, `A package named "${name}" already exists; add a version to it instead`);
        const spec = await completeSpec(api, checkSpec(b.source, b.spec));
        const p: PackageRecord = {
          id: crypto.randomUUID(), name, description: (b.description ?? '').trim(), platform: SOURCES[b.source].platform, source: b.source,
          archived: false, createdAt: api.now().toISOString(), createdBy: req.userId,
        };
        await api.store.put('packages', p, { key: p.id });
        await api.audit('create', { package: name, source: b.source, platform: p.platform }, req.userId);
        const v = await addVersion(api, p, spec, b.note || 'First version', req.userId);
        return { package: p, version: v.version };
      },
    });

    api.route({
      method: 'POST', path: '/packages/:id/versions',
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } }, body: { type: 'object', required: ['spec'], additionalProperties: false, properties: { spec: { type: 'object' }, note: { type: 'string', maxLength: 300 } } } },
      async handler(req) {
        const p = await getPackage(api, req.params.id);
        const b = req.body as { spec: Record<string, unknown>; note?: string };
        const spec = await completeSpec(api, checkSpec(p.source, b.spec));
        const v = await addVersion(api, p, spec, b.note ?? '', req.userId);
        return { package: p, version: v.version };
      },
    });

    api.route({
      method: 'POST', path: '/packages/:id/archive',
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } }, body: { type: 'object', required: ['archived'], properties: { archived: { type: 'boolean' } } } },
      async handler(req) {
        const p = await getPackage(api, req.params.id);
        const archived = !!(req.body as { archived: boolean }).archived;
        await api.store.put('packages', { ...p, archived }, { key: p.id });
        await api.audit(archived ? 'archive' : 'unarchive', { package: p.name }, req.userId);
        return { ok: true };
      },
    });
  },
};
