// Item 47: the streaming selector must hand out exactly what JSON.parse would, whatever the chunks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonSelector, selectJson, type JsonPath } from './json-select';

function run(text: string, select: (p: JsonPath) => boolean, chunkSize: number) {
  const out: Array<[JsonPath, unknown]> = [];
  const sel = new JsonSelector(select, (p, v) => out.push([p, v]));
  for (let i = 0; i < text.length; i += chunkSize) sel.write(text.slice(i, i + chunkSize));
  sel.end();
  return out;
}

const DOC = {
  bind9: { 'CVE-2026-1': { description: 'a "quoted" {brace} [bracket] \\ back\nline', releases: { trixie: { status: 'resolved', fixed_version: '1:9.20.15-1~deb13u1' } } }, 'TEMP-1': { releases: {} } },
  'util-linux': { 'CVE-2026-2': { releases: { trixie: { status: 'open' } }, scope: null, n: -1.5e3, ok: true, no: false } },
  'ke\\y "odd"': [1, 2, [3, { a: [] }], {}, '', 'é ü 😀 \u0001'],
  empty: {},
  arr: [],
  num: 12,
};
const TEXT = JSON.stringify(DOC);

test('top-level members: each one equals JSON.parse, for every chunk size', () => {
  for (const size of [1, 2, 3, 7, 64, TEXT.length]) {
    const got = run(TEXT, (p) => p.length === 1, size);
    assert.deepEqual(got.map(([p]) => p), Object.keys(DOC).map((k) => [k]), `chunk ${size}`);
    for (const [p, v] of got) assert.deepEqual(v, (DOC as Record<string, unknown>)[p[0] as string], `chunk ${size}: ${String(p[0])}`);
  }
});

test('only the asked-for members, and nested paths and array elements', () => {
  const some = run(TEXT, (p) => p.length === 1 && (p[0] === 'bind9' || p[0] === 'num'), 5);
  assert.deepEqual(some.map(([p]) => p[0]), ['bind9', 'num']);
  const elements = run(TEXT, (p) => p.length === 2 && p[0] === 'ke\\y "odd"', 4);
  assert.deepEqual(elements.map(([, v]) => v), DOC['ke\\y "odd"']);
  assert.deepEqual(elements.map(([p]) => p[1]), [0, 1, 2, 3, 4, 5]);
  const deep = run(TEXT, (p) => p.join('/') === 'bind9/CVE-2026-1/releases/trixie/fixed_version', 3);
  assert.deepEqual(deep, [[['bind9', 'CVE-2026-1', 'releases', 'trixie', 'fixed_version'], '1:9.20.15-1~deb13u1']]);
});

test('whitespace and pretty-printed input, a number at the very end, nothing selected', () => {
  const pretty = JSON.stringify(DOC, null, 2);
  assert.deepEqual(run(pretty, (p) => p.length === 1, 9).length, Object.keys(DOC).length);
  assert.deepEqual(run('  42  ', (p) => p.length === 0, 1), [[[], 42]]);
  assert.deepEqual(run('[1,2.5,-3]', (p) => p.length === 1, 1).map(([, v]) => v), [1, 2.5, -3]);
  assert.deepEqual(run(TEXT, () => false, 11), []);
});

test('broken input is an error, not a silent partial answer', () => {
  assert.throws(() => run('{"a": 1', () => true, 3), /ended inside/);
  assert.throws(() => run('{"a" 1}', () => true, 3), /expected ":"/);
  assert.throws(() => run('{"a": 1 "b": 2}', () => true, 3), /expected ","/);
});

test('a stream of bytes split inside multi-byte characters, and the size limit', async () => {
  const bytes = new TextEncoder().encode(TEXT);
  const stream = (step: number) => new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += step) c.enqueue(bytes.subarray(i, i + step));
      c.close();
    },
  });
  const got: unknown[] = [];
  const r = await selectJson(stream(1), (p) => p.length === 2 && p[0] === 'ke\\y "odd"', (_p, v) => got.push(v), 10_000_000, 2);
  assert.equal(r.selected, 6);
  assert.deepEqual(got, DOC['ke\\y "odd"']);
  await assert.rejects(selectJson(stream(100), () => true, () => undefined, 50), /larger than/);
});

test('limits against a hostile answer: nesting, a huge key, and the kept values together (review, item 51)', () => {
  const run = (text: string, select: (p: JsonPath) => boolean, limits: { chars?: number; values?: number } = {}) => {
    const sel = new JsonSelector(select, () => undefined, 1024 * 1024, Number.POSITIVE_INFINITY, limits.chars, limits.values);
    sel.write(text);
    sel.end();
    return sel.selected;
  };
  assert.throws(() => run('['.repeat(100_000), () => false), /nested deeper than 512 levels/);
  assert.equal(run(`${'['.repeat(400)}${']'.repeat(400)}`, () => false), 0, 'deep but within the limit');
  assert.throws(() => run(`{"${'k'.repeat(70_000)}":1}`, () => false), /a key is too long/);
  const many = JSON.stringify({ v: Array.from({ length: 50 }, (_, i) => ({ i, pad: 'x'.repeat(100) })) });
  const element = (p: JsonPath) => p.length === 2 && p[0] === 'v';
  assert.equal(run(many, element), 50);
  assert.throws(() => run(many, element, { values: 10 }), /too many selected values/);
  assert.throws(() => run(many, element, { chars: 1000 }), /too large together/);
});
