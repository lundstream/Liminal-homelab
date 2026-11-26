// Files the owner uploads (zip packages, item 16.4), kept under the data directory
// by id. A stored file never changes; it is read back only after its size and
// SHA-256 match what was recorded when it was stored.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ActionFile } from '../providers/types';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function filesDir(dataDir: string): string {
  return path.join(dataDir, 'files');
}

export function storedFilePath(dataDir: string, id: string): string {
  if (!ID.test(id)) throw new Error('Not a stored file id');
  return path.join(filesDir(dataDir), id);
}

export async function readStoredFile(dataDir: string, file: ActionFile): Promise<Buffer> {
  let buf: Buffer;
  try {
    buf = await fs.promises.readFile(storedFilePath(dataDir, file.id));
  } catch (err) {
    throw new Error(`The stored file ${file.name} is missing from the app's data folder (${(err as NodeJS.ErrnoException).code ?? 'unreadable'})`);
  }
  if (buf.length !== file.size) throw new Error(`The stored file ${file.name} has ${buf.length} bytes, ${file.size} were recorded: it changed on disk`);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha !== file.sha256) throw new Error(`The stored file ${file.name} no longer matches its SHA-256 (${file.sha256}): it changed on disk`);
  return buf;
}
