// Found in review (item 43): a module's endpoint answer was read whole before it was cut to the
// limit, so an address that streams without end could fill the memory. readCapped stops reading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCapped } from './host';

test('an answer longer than the limit is read only up to it, and the stream is cancelled', async () => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new TextEncoder().encode('x'.repeat(1000)));
      if (pulled > 10_000) controller.close(); // would be 10 MB; it must stop long before
    },
    cancel() { cancelled = true; },
  });
  const text = await readCapped(new Response(body), 2500);
  assert.equal(text.length, 2500);
  assert.ok(pulled <= 4, `read ${pulled} chunks`);
  assert.equal(cancelled, true);
  assert.equal(await readCapped(new Response('short'), 2500), 'short');
});
