// Found on the lab in item 48: a backup server whose API was stopped was said to refuse "the API port
// (default 8006)", Proxmox VE's port, while it listens on 8007. The message names the port asked and the
// product's own default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { connectPinned, ProxmoxApiError } from './proxmox-api';

async function freePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise((r) => srv.close(r));
  return port;
}

test('a refused connection names the port asked and the product\'s default', async () => {
  const port = await freePort();
  await assert.rejects(connectPinned({ host: '127.0.0.1', port, product: 'pbs', timeoutMs: 3000 } as Parameters<typeof connectPinned>[0]), (e: Error) => {
    assert.ok(e instanceof ProxmoxApiError);
    assert.equal(e.message, `Connection refused on port ${port} (the backup server's API, by default 8007)`);
    return true;
  });
  await assert.rejects(connectPinned({ host: '127.0.0.1', port, timeoutMs: 3000 } as Parameters<typeof connectPinned>[0]), /Connection refused on port \d+ \(the Proxmox VE API, by default 8006\)/);
});
