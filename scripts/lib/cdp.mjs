// Minimal Chrome DevTools Protocol driver for UI checks during development.
// Launches headless Edge (or BROWSER) with a throwaway profile, then drives the
// page: navigate, fill React-controlled fields, click by text, screenshot, and
// collect console errors and exceptions.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// `args`: extra browser flags, for example the lab's pinned self-signed certificate
// (`--ignore-certificate-errors-spki-list=<base64 SHA-256 of the public key>`, scripts/lab.mjs).
export async function launch({ width = 1280, height = 900, colorScheme = 'light', args = [] } = {}) {
  const exe = CANDIDATES.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('No Edge or Chrome found; set BROWSER');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-cdp-'));
  // A port nothing answers on: another browser on it would be driven instead of ours.
  let port = 0;
  for (let i = 0; i < 40 && !port; i++) {
    const p = 9300 + Math.floor(Math.random() * 500);
    const busy = await fetch(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(500) }).then(() => true, () => false);
    if (!busy) port = p;
  }
  if (!port) throw new Error('No free debugging port between 9300 and 9800');
  const proc = spawn(exe, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', `--window-size=${width},${height}`, ...args, 'about:blank',
  ], { stdio: 'ignore' });
  const killTree = () => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill();
  };
  // When the script ends without close() (an error thrown on the way), the browser goes with it: in item 51
  // 43 headless browsers were still running from such runs after close() itself had been fixed. Killing the
  // started process's tree leaves Edge's other processes running (tried: 14 were left), so on Windows every
  // Edge process whose command line names this run's own profile folder is stopped, and nothing else.
  const onExit = () => {
    if (process.platform !== 'win32') return killTree();
    const name = path.basename(profile).replace(/'/g, '');
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe'" | Where-Object { $_.CommandLine -like '*${name}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    ], { stdio: 'ignore', timeout: 20_000 });
  };
  process.once('exit', onExit);

  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) {
    await sleep(200);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
  }
  if (!wsUrl) throw new Error('Browser did not start');

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: colorScheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });

  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };

  const page = {
    errors,
    send,
    evaluate,
    async goto(url) {
      await send('Page.navigate', { url });
      await page.waitFor('document.readyState === "complete"');
      await sleep(300);
    },
    async waitFor(expr, timeoutMs = 10_000) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        if (await evaluate(`!!(${expr})`).catch(() => false)) return;
        if (Date.now() > end) throw new Error(`timed out waiting for: ${expr}`);
        await sleep(150);
      }
    },
    async waitText(text, timeoutMs = 10_000) {
      await page.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, timeoutMs);
    },
    async text() {
      return evaluate('document.body.innerText');
    },
    /** Sets a field found by its label text; works with React controlled inputs and selects. */
    async fill(labelText, value) {
      const ok = await evaluate(`(() => {
        const labels = [...document.querySelectorAll('label')];
        const label = labels.find((l) => l.textContent.trim() === ${JSON.stringify(labelText)});
        if (!label) return 'no label';
        const el = label.htmlFor ? document.getElementById(label.htmlFor) : label.parentElement.querySelector('input, select, textarea');
        if (!el) return 'no field';
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        let v = ${JSON.stringify(value)};
        if (el instanceof HTMLSelectElement) {
          const opt = [...el.options].find((o) => o.value === v || o.textContent.trim() === v || o.textContent.startsWith(v));
          if (!opt) return 'no option ' + v;
          v = opt.value;
        }
        setter.call(el, v);
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
        return 'ok';
      })()`);
      if (ok !== 'ok') throw new Error(`fill ${labelText}: ${ok}`);
    },
    /** Clicks the first visible button or link whose text matches. */
    async click(text, { exact = true, timeoutMs = 8000, within = 'body' } = {}) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const ok = await evaluate(`(() => {
          const root = document.querySelector(${JSON.stringify(within)}) ?? document.body;
          const els = [...root.querySelectorAll('button, a, [role=button], label')];
          const want = ${JSON.stringify(text)};
          const el = els.find((e) => (${exact} ? e.textContent.trim() === want : e.textContent.includes(want)) && e.offsetParent !== null && !e.disabled);
          if (!el) return false;
          el.click();
          return true;
        })()`);
        if (ok) break;
        if (Date.now() > end) throw new Error(`click: no enabled element with text "${text}"`);
        await sleep(150);
      }
      await sleep(250);
    },
    async screenshot(file) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    },
    async close() {
      try { ws.close(); } catch { /* ignore */ }
      // The whole browser, not only the process started: killing that one left Edge's other
      // processes serving the debugging port, and a later run on the same port drove an old
      // browser's pages (found in item 45; about 150 were left from earlier runs).
      try {
        const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })).json();
        const bws = new WebSocket(v.webSocketDebuggerUrl);
        await new Promise((res, rej) => { bws.onopen = res; bws.onerror = rej; setTimeout(rej, 2000); });
        bws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
        await sleep(500);
        try { bws.close(); } catch { /* ignore */ }
      } catch { /* already gone */ }
      killTree();
      process.off('exit', onExit);
      await sleep(300);
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked; leave it */ }
    },
  };
  return page;
}
