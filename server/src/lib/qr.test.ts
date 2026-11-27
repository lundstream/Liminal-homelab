// Item 55: the QR encoder against published values and an independent implementation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EC_BITS, MASKS, byteCapacity, encodeQr, formatBits, functionPatterns, penalty, qrRows, rsEncode, sizeOf, totalCodewords,
  versionBits,
} from './qr';
import { QR_REFERENCES } from '../test/qr-reference';
import { otpauthUri } from '../auth/totp';

test('Reed-Solomon codewords match the published examples', () => {
  // ISO/IEC 18004 annex I: "01234567" as version 1-M (numeric mode); the 16 data and 10 error correction codewords.
  assert.deepEqual(
    rsEncode([16, 32, 12, 86, 97, 128, 236, 17, 236, 17, 236, 17, 236, 17, 236, 17], 10),
    [165, 36, 212, 193, 237, 54, 199, 135, 44, 85],
  );
  // Thonky's QR code tutorial: "HELLO WORLD" as version 1-M (alphanumeric mode).
  assert.deepEqual(
    rsEncode([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10),
    [196, 35, 39, 119, 235, 215, 231, 226, 93, 23],
  );
});

test('the 15 format bits for every level and mask are the standard\'s table (ISO/IEC 18004 annex C)', () => {
  const TABLE: Record<keyof typeof EC_BITS, string[]> = {
    L: ['111011111000100', '111001011110011', '111110110101010', '111100010011101', '110011000101111', '110001100011000', '110110001000001', '110100101110110'],
    M: ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'],
    Q: ['011010101011111', '011000001101000', '011111100110001', '011101000000110', '010010010110100', '010000110000011', '010111011011010', '010101111101101'],
    H: ['001011010001001', '001001110111110', '001110011100111', '001100111010000', '000011101100010', '000001001010101', '000110100001100', '000100000111011'],
  };
  for (const [level, rows] of Object.entries(TABLE)) {
    rows.forEach((expected, mask) => {
      assert.equal(formatBits(EC_BITS[level as keyof typeof EC_BITS], mask).toString(2).padStart(15, '0'), expected, `${level} mask ${mask}`);
    });
  }
});

test('the 18 version bits are the standard\'s table (annex D)', () => {
  assert.deepEqual([7, 8, 9, 10].map(versionBits), [0x07c94, 0x085bc, 0x09a99, 0x0a4d3]);
});

test('byte capacities at level M are the standard\'s (versions 1 to 10)', () => {
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => byteCapacity(i + 1)), [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => totalCodewords(i + 1)), [26, 44, 70, 100, 134, 172, 196, 242, 292, 346]);
});

test('function patterns: finders with separators, timing, alignment, the dark module, and room for exactly the codewords', () => {
  const REMAINDER = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
  const ALIGN: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  for (let v = 1; v <= 10; v++) {
    const n = sizeOf(v);
    const { modules: m, isFunction: f } = functionPatterns(v);
    // The three finders: a dark 7x7 ring, a light ring, a dark 3x3 centre; a light separator around them.
    for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= n || c >= n) continue;
          const d = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          assert.equal(m[r][c], d !== 2 && d !== 4, `v${v} finder at ${r0},${c0}: ${r},${c}`);
          assert.ok(f[r][c]);
        }
      }
    }
    // Timing: row 6 and column 6 alternate between the finders, dark on even positions.
    for (let i = 8; i < n - 8; i++) {
      assert.equal(m[6][i], i % 2 === 0, `v${v} timing row ${i}`);
      assert.equal(m[i][6], i % 2 === 0, `v${v} timing column ${i}`);
    }
    // The dark module beside the bottom-left finder.
    assert.equal(m[n - 8][8], true);
    // Alignment patterns: a dark centre in a light ring in a dark ring, wherever they do not hit a finder.
    const pos = ALIGN[v];
    for (const r of pos) {
      for (const c of pos) {
        if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
        assert.equal(m[r][c], true);
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1]]) assert.equal(m[r + dr][c + dc], false, `v${v} ring at ${r},${c}`);
        for (const [dr, dc] of [[-2, 0], [2, 0], [0, -2], [0, 2], [-2, -2], [2, 2]]) assert.equal(m[r + dr][c + dc], true);
      }
    }
    // What is left is exactly the codewords plus the remainder bits.
    const free = f.flat().filter((x) => !x).length;
    assert.equal(free, totalCodewords(v) * 8 + REMAINDER[v], `v${v} data modules`);
  }
});

test('whole symbols are bit for bit those of an independent implementation (node-qrcode 1.5.4), every mask and versions 1 to 10', () => {
  const fromHex = (hex: string, n: number) => [...hex].map((h) => parseInt(h, 16).toString(2).padStart(4, '0')).join('').slice(0, n);
  assert.ok(QR_REFERENCES.length >= 14);
  const masks = new Set<number>();
  for (const ref of QR_REFERENCES) {
    const mine = encodeQr(ref.text, { version: ref.version, mask: ref.mask });
    const n = sizeOf(ref.version);
    assert.equal(mine.size, n);
    assert.deepEqual(qrRows(mine), ref.rows.map((h) => fromHex(h, n)), ref.name);
    // The smallest version that fits is the reference's too.
    assert.equal(encodeQr(ref.text).version, ref.version, `${ref.name}: version`);
    masks.add(ref.mask);
  }
  assert.equal(masks.size, 8, 'every mask is compared at least once');
});

test('the penalty rules on matrices worked out by hand', () => {
  const make = (n: number, dark: (r: number, c: number) => boolean) => Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => dark(r, c)));
  // All light: every row and column one run of 21 (3 + 16 each), 400 blocks of 2x2, 0% dark (10 steps of 5%).
  assert.deepEqual(penalty(make(21, () => false)), { n1: 42 * 19, n2: 400 * 3, n3: 0, n4: 100, total: 798 + 1200 + 100 });
  // A checkerboard: nothing at all.
  assert.deepEqual(penalty(make(21, (r, c) => (r + c) % 2 === 0)), { n1: 0, n2: 0, n3: 0, n4: 0, total: 0 });
  // The finder-like pattern with light on both sides counts once; at the edge the quiet zone is light.
  const row = (cols: number[]) => make(21, (r, c) => r === 10 && cols.includes(c));
  const pattern = (at: number) => [0, 2, 3, 4, 6].map((d) => at + d);
  assert.equal(penalty(row(pattern(5))).n3, 40);
  assert.equal(penalty(row(pattern(0))).n3, 40);
  assert.equal(penalty(row(pattern(14))).n3, 40);
  // Dark right before and right after: not preceded or followed by four light modules.
  assert.equal(penalty(row([4, ...pattern(5), 12])).n3, 0);
  // The dark share: 10 points for every full 5% away from 50%.
  const share = (count: number) => penalty(make(21, (r, c) => r * 21 + c < count)).n4;
  assert.equal(share(220), 0); // 49.9%
  assert.equal(share(199), 0); // 45.1%
  assert.equal(share(198), 10); // 44.9%
  assert.equal(share(244), 10); // 55.3%
  assert.equal(share(441), 100);
});

test('without a mask given, the one with the lowest penalty is chosen', () => {
  for (const text of ['TOTP 123', 'https://example.com', otpauthUri({ issuer: 'Homelab', account: 'owner', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' })]) {
    const auto = encodeQr(text);
    const scores = MASKS.map((_, k) => penalty(encodeQr(text, { version: auto.version, mask: k }).modules).total);
    assert.equal(auto.mask, scores.indexOf(Math.min(...scores)), text);
  }
});

test('an otpauth URI fits, and text longer than version 10 holds is refused', () => {
  const uri = otpauthUri({ issuer: 'Homelab Patching', account: 'a-user-name-of-sixty-four-characters-is-the-longest-allowed-here', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' });
  assert.ok(encodeQr(uri).version <= 10, `${uri.length} bytes`);
  assert.throws(() => encodeQr('x'.repeat(214)), /Too long/);
  assert.equal(encodeQr('x'.repeat(213)).version, 10);
  // UTF-8: the bytes count, not the characters.
  assert.equal(encodeQr('å'.repeat(7)).version, 1);
  assert.equal(encodeQr('å'.repeat(8)).version, 2);
});
