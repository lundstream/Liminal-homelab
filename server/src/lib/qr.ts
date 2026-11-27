// Item 55: a small QR code encoder (ISO/IEC 18004), enough for an otpauth:// URI: byte mode, error
// correction level M, versions 1 to 10, the mask chosen by the standard's penalty rules. No dependency.
// The UI draws the matrix as SVG. Tests: lib/qr.test.ts (Reed-Solomon against published codewords, the
// format and version information against the standard's tables, the function patterns, whole symbols).

export const QR_MAX_VERSION = 10;

/** Error correction level M: codewords per block and the blocks, per version (ISO/IEC 18004 table 9). */
const M_BLOCKS: Array<{ ec: number; groups: Array<[count: number, data: number]> }> = [
  { ec: 0, groups: [] },
  { ec: 10, groups: [[1, 16]] },
  { ec: 16, groups: [[1, 28]] },
  { ec: 26, groups: [[1, 44]] },
  { ec: 18, groups: [[2, 32]] },
  { ec: 24, groups: [[2, 43]] },
  { ec: 16, groups: [[4, 27]] },
  { ec: 18, groups: [[4, 31]] },
  { ec: 22, groups: [[2, 38], [2, 39]] },
  { ec: 22, groups: [[3, 36], [2, 37]] },
  { ec: 26, groups: [[4, 43], [1, 44]] },
];

/** Centres of the alignment patterns per version (ISO/IEC 18004 annex E). */
const ALIGNMENT: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

/** Level M's two format bits (L = 01, M = 00, Q = 11, H = 10). */
export const EC_BITS = { L: 1, M: 0, Q: 3, H: 2 } as const;

export const sizeOf = (version: number) => version * 4 + 17;

export function dataCodewords(version: number): number {
  return M_BLOCKS[version].groups.reduce((n, [count, data]) => n + count * data, 0);
}

export function totalCodewords(version: number): number {
  const b = M_BLOCKS[version];
  return dataCodewords(version) + b.ec * b.groups.reduce((n, [count]) => n + count, 0);
}

/** How many bytes fit in byte mode at level M. */
export function byteCapacity(version: number): number {
  const countBits = version < 10 ? 8 : 16;
  return Math.floor((dataCodewords(version) * 8 - 4 - countBits) / 8);
}

// ---- Reed-Solomon over GF(256), primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d) -----------------

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

/** Coefficients of the generator polynomial (x - a^0)(x - a^1)...(x - a^(n-1)), highest power left out. */
export function rsGenerator(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

/** The error correction codewords of one block: the remainder of data(x) * x^n divided by the generator. */
export function rsEncode(data: number[], ecCount: number): number[] {
  const divisor = rsGenerator(ecCount);
  const result = new Array<number>(ecCount).fill(0);
  for (const b of data) {
    const factor = b ^ result[0];
    result.shift();
    result.push(0);
    for (let i = 0; i < result.length; i++) result[i] ^= gfMul(divisor[i], factor);
  }
  return result;
}

// ---- Data: byte mode, terminator, pad bytes, blocks, interleaving -------------------------------------

export function chooseVersion(byteLength: number): number {
  for (let v = 1; v <= QR_MAX_VERSION; v++) if (byteLength <= byteCapacity(v)) return v;
  throw new Error(`Too long for a QR code of version ${QR_MAX_VERSION} (at most ${byteCapacity(QR_MAX_VERSION)} bytes)`);
}

/** The data codewords: mode 0100, the length, the bytes, a terminator of up to four 0 bits, then 0xEC 0x11. */
export function encodeData(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  const capacity = dataCodewords(version) * 8;
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  if (bits.length > capacity) throw new Error('The data does not fit this version');
  put(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xec; out.length < dataCodewords(version); pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

/** Splits the data into blocks, adds each block's error correction, and interleaves both (data first). */
export function interleave(data: number[], version: number): number[] {
  const { ec, groups } = M_BLOCKS[version];
  const blocks: number[][] = [];
  let at = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      blocks.push(data.slice(at, at + size));
      at += size;
    }
  }
  const ecBlocks = blocks.map((b) => rsEncode(b, ec));
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ec; i++) for (const b of ecBlocks) out.push(b[i]);
  return out;
}

// ---- The matrix ---------------------------------------------------------------------------------------

/** The 15 format bits for an error correction level and a mask: BCH(15,5), then XOR 101010000010010. */
export function formatBits(ecBits: number, mask: number): number {
  const data = (ecBits << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** The 18 version bits (versions 7 and up): BCH(18,6) with the generator 0x1f25. */
export function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

export interface QrMatrix {
  version: number;
  mask: number;
  size: number;
  /** modules[row][column], true = dark. */
  modules: boolean[][];
}

class Grid {
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];
  constructor(readonly size: number) {
    this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  }
  /** x is the column, y the row. */
  set(x: number, y: number, dark: boolean) {
    this.modules[y][x] = dark;
    this.isFunction[y][x] = true;
  }
}

function drawFormat(g: Grid, bits: number) {
  const bit = (i: number) => ((bits >>> i) & 1) !== 0;
  const n = g.size;
  // Around the top-left finder.
  for (let i = 0; i <= 5; i++) g.set(8, i, bit(i));
  g.set(8, 7, bit(6));
  g.set(8, 8, bit(7));
  g.set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) g.set(14 - i, 8, bit(i));
  // The second copy, beside the other two finders.
  for (let i = 0; i < 8; i++) g.set(n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) g.set(8, n - 15 + i, bit(i));
  g.set(8, n - 8, true); // the dark module
}

/** Finders, separators, timing, alignment, the dark module, and the format and version areas. */
export function functionPatterns(version: number): { modules: boolean[][]; isFunction: boolean[][] } {
  const g = new Grid(sizeOf(version));
  drawFunctionPatterns(g, version);
  return { modules: g.modules, isFunction: g.isFunction };
}

function drawFunctionPatterns(g: Grid, version: number) {
  const n = g.size;
  for (let i = 0; i < n; i++) {
    g.set(6, i, i % 2 === 0);
    g.set(i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        g.set(x, y, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3);
  finder(n - 4, 3);
  finder(3, n - 4);
  const pos = ALIGNMENT[version];
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      // Not on top of the three finders.
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) g.set(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }
  drawFormat(g, 0); // reserved now, written with the chosen mask later
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      g.set(a, b, dark); // above the bottom-left finder... and
      g.set(b, a, dark); // ...left of the top-right one
    }
  }
}

/** Places the codewords in the two-column zigzag from the bottom right, skipping function modules. */
function drawCodewords(g: Grid, codewords: number[]) {
  const n = g.size;
  let i = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // the vertical timing pattern
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = upward ? n - 1 - vert : vert;
        if (g.isFunction[y][x]) continue;
        if (i < codewords.length * 8) {
          g.modules[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          i++;
        }
        // The remainder bits (0 to 7) stay light.
      }
    }
  }
}

/** The eight mask conditions; i is the row, j the column (ISO/IEC 18004 table 10). */
export const MASKS: Array<(i: number, j: number) => boolean> = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

function applyMask(g: Grid, mask: number) {
  for (let y = 0; y < g.size; y++) {
    for (let x = 0; x < g.size; x++) {
      if (!g.isFunction[y][x] && MASKS[mask](y, x)) g.modules[y][x] = !g.modules[y][x];
    }
  }
}

export interface Penalty { n1: number; n2: number; n3: number; n4: number; total: number }

/**
 * The four penalty rules (ISO/IEC 18004 section 7.8.3): runs of five or more of one colour in a row or
 * column (3 + the length beyond 5), 2x2 blocks of one colour (3 each), the finder-like 1:1:3:1:1 pattern
 * with four light modules on one side (40 each; the light quiet zone outside the symbol counts as light),
 * and the share of dark modules away from 50% (10 for every full 5%).
 */
export function penalty(m: boolean[][]): Penalty {
  const n = m.length;
  let n1 = 0;
  let n2 = 0;
  let n3 = 0;
  const at = (row: number, col: number, horizontal: boolean) => {
    const y = horizontal ? row : col;
    const x = horizontal ? col : row;
    return x >= 0 && y >= 0 && x < n && y < n ? m[y][x] : false; // outside the symbol: light
  };
  const PATTERN = [true, false, true, true, true, false, true];
  for (const horizontal of [true, false]) {
    for (let line = 0; line < n; line++) {
      let run = 1;
      for (let k = 1; k <= n; k++) {
        if (k < n && at(line, k, horizontal) === at(line, k - 1, horizontal)) {
          run++;
        } else {
          if (run >= 5) n1 += 3 + (run - 5);
          run = 1;
        }
      }
      // The pattern starts and ends dark, so it lies inside the symbol; its light sides may reach outside.
      for (let k = 0; k + 6 < n; k++) {
        if (!PATTERN.every((dark, d) => at(line, k + d, horizontal) === dark)) continue;
        const lightBefore = [1, 2, 3, 4].every((d) => !at(line, k - d, horizontal));
        const lightAfter = [7, 8, 9, 10].every((d) => !at(line, k + d, horizontal));
        // "Preceded or followed by" a light area: one with light on both sides counts once.
        if (lightBefore || lightAfter) n3 += 40;
      }
    }
  }
  for (let y = 0; y + 1 < n; y++) {
    for (let x = 0; x + 1 < n; x++) {
      const c = m[y][x];
      if (m[y][x + 1] === c && m[y + 1][x] === c && m[y + 1][x + 1] === c) n2 += 3;
    }
  }
  let dark = 0;
  for (const row of m) for (const c of row) if (c) dark++;
  const percent = (dark * 100) / (n * n);
  const n4 = 10 * Math.floor(Math.abs(percent - 50) / 5);
  return { n1, n2, n3, n4, total: n1 + n2 + n3 + n4 };
}

/**
 * Encodes text (UTF-8) in byte mode at level M. The version is the smallest that fits unless given; the
 * mask is the one with the lowest penalty unless given (tests compare against fixed masks).
 */
export function encodeQr(text: string, opts: { version?: number; mask?: number } = {}): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const version = opts.version ?? chooseVersion(bytes.length);
  if (version < 1 || version > QR_MAX_VERSION) throw new Error(`Versions 1 to ${QR_MAX_VERSION} only`);
  if (bytes.length > byteCapacity(version)) throw new Error(`Too long for version ${version}`);
  const codewords = interleave(encodeData(bytes, version), version);
  const build = (mask: number) => {
    const g = new Grid(sizeOf(version));
    drawFunctionPatterns(g, version);
    drawCodewords(g, codewords);
    applyMask(g, mask);
    drawFormat(g, formatBits(EC_BITS.M, mask));
    return g;
  };
  let mask = opts.mask;
  if (mask === undefined) {
    let best = Infinity;
    for (let k = 0; k < 8; k++) {
      const p = penalty(build(k).modules).total;
      if (p < best) {
        best = p;
        mask = k;
      }
    }
  }
  const g = build(mask!);
  return { version, mask: mask!, size: g.size, modules: g.modules };
}

/** Rows of 0 and 1 (1 = dark), the form the API sends to the UI. */
export function qrRows(m: QrMatrix): string[] {
  return m.modules.map((row) => row.map((c) => (c ? '1' : '0')).join(''));
}
