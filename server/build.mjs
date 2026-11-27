// Bundles the server into dist/index.js. Dependencies in node_modules stay
// external; only our own source is bundled. Type checking is `npm run typecheck`.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

await build({
  // src/edge.ts: the public demo's edge (item 57), Node built-ins only.
  entryPoints: ['src/index.ts', 'src/cli.ts', 'src/edge.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
  define: { __LIMINAL_VERSION__: JSON.stringify(pkg.version) },
  logLevel: 'info',
});
