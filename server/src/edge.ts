// Item 57: the public demo's edge, run from the demo image as `node server/dist/edge.js`
// (docker-compose.public-demo.yml). `--check` is its health check: one request through it to the app.
import http from 'node:http';
import { edgeOptionsFromEnv, startEdge } from './demo/edge';
import { installNetworkGuard } from './demo/guard';

const log = (msg: string, fields: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ ts: new Date().toISOString(), level: msg.includes('refused') ? 'warn' : 'info', msg, ...fields }));

async function main() {
  const o = edgeOptionsFromEnv(process.env);
  if (process.argv.includes('--check')) {
    const req = http.get({ host: '127.0.0.1', port: o.port, path: '/api/v1/health', timeout: 4000 }, (res) => {
      res.resume();
      process.exit(res.statusCode === 200 ? 0 : 1);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => process.exit(1));
    return;
  }
  // The edge sits on a network with a way out; the same guard as the demo's lets this process reach
  // the app and nothing else (no other socket, no DNS of another name, no UDP, no program).
  installNetworkGuard([{ host: o.upstream.host, port: o.upstream.port }], (what) => log('edge: refused an outside connection', { what }));
  const edge = await startEdge({ ...o, log });
  const stop = (signal: string) => {
    log(`edge: received ${signal}, shutting down`);
    const force = setTimeout(() => process.exit(0), 5000);
    force.unref();
    void edge.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

main().catch((err) => {
  console.error('fatal:', (err as Error).message);
  process.exit(1);
});
