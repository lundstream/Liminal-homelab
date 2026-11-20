import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Duplex } from 'node:stream';
import { httpOver } from './http-over';

/** A duplex stream that answers one HTTP request with a fixed response. */
function fakeServerStream(responseText: string) {
  const toClient = new PassThrough();
  let received = '';
  const stream = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      received += chunk.toString();
      if (received.includes('\r\n\r\n')) {
        this.push(responseText);
        this.push(null);
      }
      cb();
    },
  });
  void toClient;
  return { stream, received: () => received };
}

test('the request goes over the given stream, never a new TCP connection', async () => {
  const body = '{"ok":true}';
  const fake = fakeServerStream(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
  const res = await httpOver(fake.stream, { method: 'GET', path: '/version', host: 'docker', headers: { Authorization: 'secret' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.toString(), body);
  assert.match(fake.received(), /^GET \/version HTTP\/1.1/);
  assert.match(fake.received(), /Authorization: secret/);
});
