// Item 47 (D-209): reads a large JSON document as it arrives and keeps only the values whose path
// is asked for, so a 93 MB file (Debian's security tracker) or a 20 MB one (a month of Microsoft's
// update guide) never has to be held, or parsed, as a whole. Everything else is skipped character by
// character without building it. The text of each kept value is parsed with JSON.parse, so a value
// the scanner hands out is exactly what JSON.parse would have made of it.

export type JsonPath = Array<string | number>;

// Limits against a hostile or wrong answer (found by the review in item 51: 128 MB of "[[[[" made one
// frame each, and the kept values had no limit together). The real sources nest fewer than ten levels.
const MAX_NESTING = 512;
const MAX_KEY_CHARS = 64 * 1024;

type Frame = { type: 'o'; key: string | null; state: 'key' | 'colon' | 'value' | 'comma' } | { type: 'a'; index: number; state: 'value' | 'comma' };

export class JsonSelector {
  private stack: Frame[] = [];
  private rootDone = false;
  private inString = false;
  private escape = false;
  private stringIsKey = false;
  private keyRaw = '';
  /** A primitive (number, true, false, null) being read. */
  private inPrimitive = false;
  private capture: { depth: number; path: JsonPath; parts: string[] } | null = null;
  private captureFrom = -1;
  private count = 0;
  private keptChars = 0;

  constructor(
    private readonly select: (path: JsonPath) => boolean,
    private readonly onValue: (path: JsonPath, value: unknown) => void,
    private readonly maxValueChars = 64 * 1024 * 1024,
    /** Values deeper than this are never selected, so their paths are never built (speed). */
    private readonly maxDepth = Number.POSITIVE_INFINITY,
    /** All kept values together, as text, and how many: past either the answer is refused. */
    private readonly maxKeptChars = 96 * 1024 * 1024,
    private readonly maxValues = 500_000,
  ) {}

  /** Hands out one complete value, within the limits for all of them together. */
  private emit(path: JsonPath, text: string) {
    this.keptChars += text.length;
    this.count++;
    if (this.keptChars > this.maxKeptChars) throw new Error('JSON: the selected values are too large together');
    if (this.count > this.maxValues) throw new Error('JSON: too many selected values');
    this.onValue(path, JSON.parse(text));
  }

  /** How many values were handed out. */
  get selected(): number {
    return this.count;
  }

  private path(): JsonPath {
    return this.stack.map((f) => (f.type === 'o' ? (f.key ?? '') : f.index));
  }

  private expectsValue(): boolean {
    const top = this.stack[this.stack.length - 1];
    if (!top) return !this.rootDone;
    return top.state === 'value';
  }

  private startValue(chunk: string, i: number) {
    if (!this.capture && this.stack.length <= this.maxDepth && this.select(this.path())) {
      this.capture = { depth: this.stack.length, path: this.path(), parts: [] };
      this.captureFrom = i;
    }
  }

  /** A value at the current depth is complete: the parent waits for a comma, a captured value is handed out. */
  private endValue(chunk: string, i: number) {
    const top = this.stack[this.stack.length - 1];
    if (top) top.state = 'comma';
    else this.rootDone = true;
    if (this.capture && this.capture.depth === this.stack.length) {
      this.capture.parts.push(chunk.slice(this.captureFrom, i + 1));
      const text = this.capture.parts.join('');
      const path = this.capture.path;
      this.capture = null;
      this.captureFrom = -1;
      this.emit(path, text);
    }
  }

  write(chunk: string): void {
    if (this.capture) this.captureFrom = 0;
    const n = chunk.length;
    for (let i = 0; i < n; i++) {
      const c = chunk.charCodeAt(i);
      if (this.inString) {
        if (!this.stringIsKey && !this.capture && !this.escape) {
          // Fast path: a string nobody keeps, up to its next quote or backslash.
          let j = i;
          while (j < n) {
            const d = chunk.charCodeAt(j);
            if (d === 34 || d === 92) break;
            j++;
          }
          i = j;
          if (i >= n) break;
        }
        const d = chunk.charCodeAt(i);
        if (this.escape) {
          this.escape = false;
          if (this.stringIsKey) this.keyRaw += chunk[i];
          continue;
        }
        if (d === 92) {
          this.escape = true;
          if (this.stringIsKey) this.keyRaw += '\\';
          continue;
        }
        if (d === 34) {
          this.inString = false;
          if (this.stringIsKey) {
            const top = this.stack[this.stack.length - 1] as Extract<Frame, { type: 'o' }>;
            top.key = JSON.parse(`"${this.keyRaw}"`) as string;
            top.state = 'colon';
            this.stringIsKey = false;
          } else {
            this.endValue(chunk, i);
          }
          continue;
        }
        if (this.stringIsKey && (this.keyRaw += chunk[i]).length > MAX_KEY_CHARS) throw new Error('JSON: a key is too long');
        continue;
      }
      if (this.inPrimitive) {
        // Numbers and literals end at a delimiter, which is then read as itself.
        if (c === 44 || c === 125 || c === 93 || c === 32 || c === 10 || c === 13 || c === 9) {
          this.inPrimitive = false;
          this.endValue(chunk, i - 1);
        } else {
          continue;
        }
      }
      if (c === 32 || c === 10 || c === 13 || c === 9) continue;
      const top = this.stack[this.stack.length - 1];
      if (top && top.type === 'o' && top.state === 'key') {
        if (c === 34) {
          this.inString = true;
          this.stringIsKey = true;
          this.keyRaw = '';
          continue;
        }
        if (c === 125) { // an empty object, or a trailing position after '{'
          this.closeContainer(chunk, i);
          continue;
        }
        throw new Error(`JSON: expected a key at character ${i}`);
      }
      if (top && top.type === 'o' && top.state === 'colon') {
        if (c !== 58) throw new Error(`JSON: expected ":" at character ${i}`);
        top.state = 'value';
        continue;
      }
      if (top && top.state === 'comma') {
        if (c === 44) {
          if (top.type === 'o') top.state = 'key';
          else {
            top.index++;
            top.state = 'value';
          }
          continue;
        }
        if ((c === 125 && top.type === 'o') || (c === 93 && top.type === 'a')) {
          this.closeContainer(chunk, i);
          continue;
        }
        throw new Error(`JSON: expected "," or a closing bracket at character ${i}`);
      }
      if (top && top.type === 'a' && c === 93) { // an empty array
        this.closeContainer(chunk, i);
        continue;
      }
      if (!this.expectsValue()) throw new Error(`JSON: unexpected character at ${i}`);
      if ((c === 123 || c === 91) && this.stack.length >= MAX_NESTING) throw new Error(`JSON: nested deeper than ${MAX_NESTING} levels`);
      this.startValue(chunk, i);
      if (c === 123) this.stack.push({ type: 'o', key: null, state: 'key' });
      else if (c === 91) this.stack.push({ type: 'a', index: 0, state: 'value' });
      else if (c === 34) {
        this.inString = true;
        this.stringIsKey = false;
      } else this.inPrimitive = true;
    }
    if (this.capture) {
      this.capture.parts.push(chunk.slice(this.captureFrom));
      if (this.capture.parts.reduce((s, p) => s + p.length, 0) > this.maxValueChars) throw new Error('JSON: a selected value is too large');
    }
  }

  private closeContainer(chunk: string, i: number) {
    this.stack.pop();
    this.endValue(chunk, i);
  }

  /** Call when the input has ended: a number at the very end is completed, anything open is an error. */
  end(): void {
    if (this.inPrimitive) {
      this.inPrimitive = false;
      const parts = this.capture?.parts ?? [];
      if (this.capture && this.capture.depth === this.stack.length) {
        const text = parts.join('');
        const path = this.capture.path;
        this.capture = null;
        this.emit(path, text);
      }
      if (!this.stack.length) this.rootDone = true;
    }
    if (this.stack.length || this.inString) throw new Error('JSON: the document ended inside a value');
  }
}

/** Runs the selector over a stream of bytes (UTF-8), stopping at `maxBytes`. */
export async function selectJson(
  body: ReadableStream<Uint8Array>,
  select: (path: JsonPath) => boolean,
  onValue: (path: JsonPath, value: unknown) => void,
  maxBytes: number,
  maxDepth = Number.POSITIVE_INFINITY,
): Promise<{ bytes: number; selected: number }> {
  const sel = new JsonSelector(select, onValue, 64 * 1024 * 1024, maxDepth);
  const decoder = new TextDecoder('utf-8');
  const reader = body.getReader();
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`The answer is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    }
    sel.write(decoder.decode(value, { stream: true }));
  }
  const rest = decoder.decode();
  if (rest) sel.write(rest);
  sel.end();
  return { bytes, selected: sel.selected };
}
