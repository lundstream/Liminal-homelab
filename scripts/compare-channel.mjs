// Item 42 on the lab: compares what ntfy received with the mail the lab's mail catcher got for the
// same event, and writes both into docs/competition/screens/real/<name>.txt.
//   node scripts/compare-channel.mjs <ntfy poll json file> <mail id> <name>
import fs from 'node:fs';
import { mailText, saveText } from './lab.mjs';

const [file, mailId, name] = process.argv.slice(2);
const msgs = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const n = msgs.find((m) => /rolled back/.test(m.title));
const m = mailText(mailId);
const mail = `Subject: ${m.Subject}

${m.Text}`;
const mailCore = String(m.Text).replace(/\r\n/g, '\n').split('\n--\n')[0].trim();
const same = n.message.startsWith(mailCore);
console.log(`ntfy title: ${n.title}\nsame text as the mail (before its footer): ${same}`);
saveText(name, [
  'Item 42, 27 November 2026, on the lab: one real event (scenario D v2 rolled back on lab-linux), as ntfy received it',
  'and as the lab mail catcher received the mail. The ntfy server ran inside lab-app for this test only.',
  `Same text as the mail, before the mail's footer: ${same}.`, '',
  '--- ntfy ---', `title: ${n.title}`, `priority: ${n.priority}, tags: ${n.tags?.join(', ')}`, n.message, '',
  '--- mail ---', mail,
].join('\n'));
