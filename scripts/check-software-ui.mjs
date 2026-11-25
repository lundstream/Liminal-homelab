// Item 16.5: "adding a package must take seconds", checked in a real (headless Edge)
// browser against the running dev UI with the software module on. Adds a winget
// package and a zip package (a real upload of a small zip from a temp folder) through
// the Software page's short form, then follows "Pick machines and a schedule" into the
// schedule form and checks the package is chosen and the machines are listed. Times
// each step. Saves nothing beyond the two packages; schedules are not saved.
//
//   node scripts/check-software-ui.mjs <out dir> [--theme light|dark] [--width 1360]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { launch } from './lib/cdp.mjs';

const UI = process.env.LIMINAL_UI ?? 'http://localhost:5400';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const theme = opt('theme', 'light');
const width = Number(opt('width', '1360'));
const outDir = args[0];
if (!outDir) {
  console.error('usage: node scripts/check-software-ui.mjs <out dir> [--theme light|dark] [--width 1360]');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });

/** A small valid zip (stored), written to a new temp folder. */
function zipFile() {
  const data = Buffer.from('@echo installed by the dev check\r\n');
  const name = Buffer.from('setup.cmd');
  const crc = zlib.crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16);
  c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + data.length, 16);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-zip-'));
  const file = path.join(dir, 'demo-tool-1.0.zip');
  fs.writeFileSync(file, Buffer.concat([local, name, data, c, name, end]));
  return file;
}

const page = await launch({ width, height: 900, colorScheme: theme });
const timings = [];
const timed = async (label, fn) => {
  const t = Date.now();
  await fn();
  timings.push(`${label}: ${((Date.now() - t) / 1000).toFixed(1)} s`);
};
const shot = async (name) => {
  const h = await page.evaluate('Math.min(6000, Math.max(document.documentElement.scrollHeight, (document.querySelector(".modal")?.scrollHeight ?? 0) + 120))');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: Math.max(900, h), deviceScaleFactor: 1, mobile: width < 600 });
  await sleep(250);
  const file = path.join(outDir, `${name}-${theme}-${width}.png`);
  await page.screenshot(file);
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  const overflow = await page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1');
  console.log(`${file}${overflow ? '  (WARNING: horizontal page scroll)' : ''}`);
};
const choose = (label) => page.evaluate(`(() => {
  const l = [...document.querySelectorAll('label.check')].find((x) => x.textContent.includes(${JSON.stringify(label)}));
  if (!l) return false;
  l.querySelector('input').click();
  return true;
})()`);

try {
  await page.goto(`${UI}/`);
  await page.waitFor('document.querySelector("#u") || document.querySelector("nav")', 15_000);
  if (await page.evaluate('!!document.querySelector("#u")')) {
    await page.fill('Username', process.env.LIMINAL_USER ?? 'fredrik');
    await page.fill('Password', process.env.LIMINAL_PASSWORD ?? 'a long dev password 123');
    await page.click('Sign in');
    await page.waitFor('!!document.querySelector("nav")', 15_000);
  }
  const tag = Date.now().toString(36).slice(-5);

  // winget: a name, the source, the id. Then the machines and when.
  await timed('winget package: open the form, fill three fields, save', async () => {
    await page.goto(`${UI}/m/software`);
    await page.waitText('Add a package', 20_000);
    await page.click('Add a package');
    await page.waitText('Where it comes from');
    await page.fill('Name', `7-Zip ${tag}`);
    if (!(await choose('Windows: winget'))) throw new Error('no winget choice');
    await page.waitText('winget id');
    await page.fill('winget id', '7zip.7zip');
    await shot('package-winget-form');
    await page.click('Save');
    await page.waitText('Pick machines and a schedule');
  });
  await timed('from "Pick machines and a schedule" to the machine list', async () => {
    await page.click('Pick machines and a schedule');
    await page.waitText('Version (pinned)');
    await choose('An OS type');
    await choose('Every Windows target');
    await page.waitFor('document.body.innerText.includes("right now:") || document.body.innerText.includes("No machine matches")', 20_000);
  });
  const form = await page.text();
  if (!form.includes(`7-Zip ${tag}`)) throw new Error('the schedule form does not show the package');
  await shot('package-winget-schedule');

  // A zip: upload (a real upload through the browser), the install command, a detection rule.
  await timed('zip package: upload, command, detection, save', async () => {
    await page.goto(`${UI}/m/software`);
    await page.waitText('Add a package', 20_000);
    await page.click('Add a package');
    await page.waitText('Where it comes from');
    await page.fill('Name', `Demo tool ${tag}`);
    if (!(await choose('Windows: a zip package'))) throw new Error('no zip choice');
    await page.waitText('Zip file');
    const file = zipFile();
    const { root } = await page.send('DOM.getDocument', {});
    const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
    await page.send('DOM.setFileInputFiles', { nodeId, files: [file] });
    await page.waitText('SHA-256 ', 20_000);
    await page.fill('Install command', 'setup.cmd');
    await choose('a file exists');
    await page.evaluate(`(() => {
      const i = [...document.querySelectorAll('input.mono')].find((x) => x.placeholder.startsWith('C:'));
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(i, 'C:\\\\Program Files\\\\Demo\\\\demo.exe');
      i.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await shot('package-zip-form');
    await page.click('Save');
    await page.waitText('Pick machines and a schedule');
  });
  await shot('software-after-add');

  // D-160 (found on the lab): "Schedule…" on a script's row changes only the query of the
  // Schedules page, which stays mounted; the form must open anyway.
  await timed('script library: "Schedule…" opens the form with the script chosen', async () => {
    await page.goto(`${UI}/schedules?tab=scripts`);
    await page.waitText('New script', 20_000);
    await page.click('Schedule…');
    await page.waitText('Version (pinned)', 10_000);
  });
  if (page.errors.length) throw new Error(`console errors:\n${page.errors.join('\n')}`);
  console.log(timings.join('\n'));
} finally {
  await page.close();
}
