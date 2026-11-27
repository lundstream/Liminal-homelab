// Item 54 on the lab: the morning message switched on for an hour (or off again) through the app's API, as the
// Settings form does; then the overview's "Since yesterday evening" as a picture and text.
//   node scripts/lab-morning.mjs on <hour> | off | shot <shot name>
import { apiLogin, call, browser, signIn, open, shot, saveText, sleep, say } from './lab.mjs';

const [cmd, arg] = process.argv.slice(2);
await apiLogin();
if (cmd === 'on' || cmd === 'off') {
  const cur = (await call('GET', '/api/v1/settings/notify')).notify;
  const body = { unreachableHours: cur.unreachableHours, weeklyDay: cur.weeklyDay, weeklyHour: cur.weeklyHour, immediateJobFailures: cur.immediateJobFailures, morningSummary: cmd === 'on', morningHour: cmd === 'on' ? Number(arg) : cur.morningHour };
  const r = (await call('PUT', '/api/v1/settings/notify', body)).notify;
  say(`morning summary ${r.morningSummary ? `on at ${r.morningHour}:00` : 'off'}`);
} else if (cmd === 'shot') {
  const page = await browser({ height: 1000, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/', 'Since yesterday evening');
    await sleep(2500);
    saveText(arg, await page.evaluate('document.querySelector(".last-night")?.innerText ?? ""'));
    await shot(page, arg);
  } finally { await page.close(); }
} else {
  console.error('usage: node scripts/lab-morning.mjs on <hour> | off | shot <name>');
  process.exit(2);
}
process.exit(0);
