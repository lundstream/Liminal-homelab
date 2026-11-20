// The Windows helper scripts shipped with the app (deploy/windows/helper), read
// from disk so the UI can show exactly what will be installed.
import fs from 'node:fs';
import path from 'node:path';

function helperDir(): string {
  const candidates = [
    process.env.LIMINAL_HELPER_DIR,
    path.resolve(import.meta.dirname ?? '.', '..', '..', '..', 'deploy', 'windows', 'helper'), // server/src/lib
    path.resolve(import.meta.dirname ?? '.', '..', '..', 'deploy', 'windows', 'helper'), // server/dist
    '/app/deploy/windows/helper',
  ].filter(Boolean) as string[];
  const hit = candidates.find((c) => fs.existsSync(path.join(c, 'runner.ps1')));
  if (!hit) throw new Error('The Windows helper scripts are missing from this installation');
  return hit;
}

export function helperFiles() {
  const dir = helperDir();
  return {
    version: fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim(),
    runner: fs.readFileSync(path.join(dir, 'runner.ps1'), 'utf8'),
    install: fs.readFileSync(path.join(dir, 'install.ps1'), 'utf8'),
    uninstall: fs.readFileSync(path.join(dir, 'uninstall.ps1'), 'utf8'),
  };
}
