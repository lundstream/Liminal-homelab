// Item 58: does each film play in a real browser? Opens the file in headless Edge (scripts/lib/cdp.mjs), plays it muted
// from the start for four seconds, then from four seconds before its end to the end, and prints what the browser
// reports: codec support, size, length, how far the first part got, and whether it reached the end without an error.
// Closes the browser.
//
//   node scripts/video/check-play.mjs docs/competition/video/scenario-b-kort.mp4 [more.mp4]
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../lib/cdp.mjs';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node scripts/video/check-play.mjs <file.mp4>...');
  process.exit(2);
}
const page = await launch({ width: 800, height: 600 });
let failed = 0;
try {
  for (const f of files) {
    await page.goto(pathToFileURL(path.resolve(f)).href);
    const r = await page.evaluate(`new Promise((resolve) => {
      const v = document.querySelector('video') || Object.assign(document.body.appendChild(document.createElement('video')), { src: location.href });
      const out = { canPlay: v.canPlayType('video/mp4; codecs="avc1.640028"') };
      const done = (how) => resolve({ ...out, how, width: v.videoWidth, height: v.videoHeight, duration: Math.round(v.duration * 10) / 10, at: Math.round(v.currentTime * 10) / 10, error: v.error ? v.error.code : null });
      v.muted = true;
      v.onerror = () => done('error');
      v.onended = () => done('ended');
      const start = () => {
        v.currentTime = 0;
        v.play().catch((e) => done('play refused: ' + e.message));
        setTimeout(() => { out.firstPartReached = Math.round(v.currentTime * 10) / 10; v.currentTime = v.duration - 4; }, 4000);
      };
      // The browser's own page for a video may have read it already (and started it).
      if (v.readyState >= 1) start(); else v.onloadedmetadata = start;
      setTimeout(() => done('timeout'), 30000);
    })`);
    const ok = r.how === 'ended' && !r.error && r.width > 0 && r.firstPartReached >= 2;
    if (!ok) failed++;
    console.log(`${ok ? 'ok' : 'FAILED'}: ${path.basename(f)}: ${JSON.stringify(r)}`);
  }
} finally {
  await page.close();
}
process.exit(failed ? 1 : 0);
