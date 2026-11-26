// Item 39: Settings, Backups: the backup server (Proxmox Backup Server), its preflight, and what it
// holds per guest. Read only towards the server; the token secret is sealed and never returned.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { badRequest } from '../errors';
import { BackupError, backupOverview, clearBackupConfig, readBackups, saveBackupConfig, testBackupServer } from '../../services/backups';

export async function backupRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/backups', async () => backupOverview(ctx));

  app.put<{ Body: { host: string; port: number; tokenId: string; maxAgeDays: number; secret?: string | null } }>('/api/v1/backups', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['host', 'port', 'tokenId', 'maxAgeDays'],
        properties: {
          host: { type: 'string', maxLength: 255 }, port: { type: 'integer' }, tokenId: { type: 'string', maxLength: 200 },
          maxAgeDays: { type: 'integer' }, secret: { type: ['string', 'null'], maxLength: 200 },
        },
      },
    },
  }, async (req) => {
    try {
      return { config: await saveBackupConfig(ctx, req.user!.id, req.body) };
    } catch (err) {
      if (err instanceof BackupError) throw badRequest(err.message);
      throw err;
    }
  });

  app.delete('/api/v1/backups', async (req) => {
    await clearBackupConfig(ctx, req.user!.id);
    return { config: null };
  });

  /** The server's preflight: certificate, token, what it sees, and no more rights than needed. */
  app.post('/api/v1/backups/test', async () => {
    try {
      return await testBackupServer(ctx);
    } catch (err) {
      if (err instanceof BackupError) throw badRequest(err.message);
      throw err;
    }
  });

  app.post('/api/v1/backups/read', async () => {
    await readBackups(ctx);
    return backupOverview(ctx);
  });
}
