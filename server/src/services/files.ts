// Uploaded files (item 16.4: zip packages for the software module). The size limit
// (Settings, General) is enforced before anything is stored: a declared length over
// it is refused without reading the body, and a body that grows past it is cut off and
// thrown away. The SHA-256 is computed while the file is written; the file is moved
// into place only when it is complete. A stored file never changes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { and, eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { storedFiles } from '../db/schema';
import { filesDir, storedFilePath } from '../lib/filestore';
import { getSetting } from './settings';
import { audit } from '../lib/audit';
import { HttpError } from '../http/errors';

export type StoredFileRow = typeof storedFiles.$inferSelect;

/** A file name as stored and shown: no folders, only plain characters. */
export function cleanFileName(raw: string): string {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 120);
  return clean || 'upload';
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;

export async function storeUpload(
  ctx: AppContext, moduleId: string, userId: string,
  input: { name: string; contentLength: number | null; stream: Readable },
): Promise<StoredFileRow> {
  const limitMb = await getSetting(ctx, 'files.maxUploadMb');
  const max = limitMb * 1024 * 1024;
  if (input.contentLength === null || !Number.isFinite(input.contentLength)) {
    input.stream.resume();
    throw new HttpError(411, 'Send the file with its length (Content-Length)');
  }
  if (input.contentLength > max) {
    // Refused before reading the body: nothing is stored.
    input.stream.resume();
    throw new HttpError(413, `The file is ${mb(input.contentLength)}; the limit is ${limitMb} MB (Settings, General)`);
  }
  if (input.contentLength === 0) throw new HttpError(400, 'The file is empty');
  const name = cleanFileName(input.name);
  const dir = filesDir(ctx.cfg.dataDir);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const id = crypto.randomUUID();
  const tmp = path.join(dir, `.upload-${id}`);
  const hash = crypto.createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  try {
    await new Promise<void>((resolve, reject) => {
      input.stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > max) {
          input.stream.destroy();
          reject(new HttpError(413, `The file is larger than its declared size and passed the limit of ${limitMb} MB; nothing was stored`));
          return;
        }
        if (head.length < 4) head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
        hash.update(chunk);
        if (!out.write(chunk)) {
          input.stream.pause();
          out.once('drain', () => input.stream.resume());
        }
      });
      input.stream.on('end', () => resolve());
      input.stream.on('error', reject);
      out.on('error', reject);
    });
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    if (size !== input.contentLength) throw new HttpError(400, `The upload stopped after ${size} of ${input.contentLength} bytes; nothing was stored`);
    await fs.promises.rename(tmp, storedFilePath(ctx.cfg.dataDir, id));
  } catch (err) {
    out.destroy();
    await fs.promises.rm(tmp, { force: true });
    throw err;
  }
  const sha256 = hash.digest('hex');
  const isZip = head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  const [row] = await ctx.db.insert(storedFiles).values({ id, moduleId, name, size, sha256, isZip, createdBy: userId, createdAt: ctx.clock.now() }).returning();
  await audit(ctx, { userId, action: `module.${moduleId}.file_upload`, subjectType: 'module', subjectId: moduleId, details: { file: id, name, size, sha256 } });
  return row;
}

export async function moduleFile(ctx: Pick<AppContext, 'db'>, moduleId: string, id: string): Promise<StoredFileRow | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const [row] = await ctx.db.select().from(storedFiles).where(and(eq(storedFiles.id, id), eq(storedFiles.moduleId, moduleId)));
  return row ?? null;
}
