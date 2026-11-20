// Runs the API (tsx watch, port 3400) and the UI (Vite, port 5400) together.
// Start the dev database first: npm run db:up
import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const procs = [
  ['server', ['run', 'dev', '-w', 'server']],
  ['web', ['run', 'dev', '-w', 'web']],
].map(([name, args]) => {
  const p = spawn(isWin ? 'npm.cmd' : 'npm', args, { stdio: ['ignore', 'pipe', 'pipe'], shell: isWin, env: process.env });
  const prefix = (line) => `[${name}] ${line}`;
  for (const stream of [p.stdout, p.stderr]) {
    let buf = '';
    stream.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) (stream === p.stderr ? process.stderr : process.stdout).write(prefix(l) + '\n');
    });
  }
  p.on('exit', (code) => {
    console.log(prefix(`exited with ${code}`));
    for (const other of procs) if (other !== p && !other.killed) other.kill();
    process.exitCode = code ?? 0;
  });
  return p;
});

process.on('SIGINT', () => procs.forEach((p) => p.kill()));
