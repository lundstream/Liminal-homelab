// scripts/token-usage.ps1 (item 35a): subagents are told apart, belong to their parent
// session, and are counted through it; each message id is counted once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve(import.meta.dirname, '../../../scripts/token-usage.ps1');

function shell(): string | null {
  for (const exe of ['pwsh', 'powershell.exe']) {
    const r = spawnSync(exe, ['-NoProfile', '-Command', '1'], { encoding: 'utf8' });
    if (r.status === 0) return exe;
  }
  return null;
}
const exe = shell();

function reply(id: string, when: string, tokens: number, extra = ''): string {
  return JSON.stringify({
    timestamp: when,
    message: { id, model: 'claude-test', content: extra, usage: { input_tokens: tokens, output_tokens: tokens * 10, cache_creation_input_tokens: tokens * 100, cache_read_input_tokens: tokens * 1000 } },
  });
}
const total = (n: number) => n * 1111;

test('token-usage.ps1 names subagents in full, gives their parent, counts them through it, and counts each reply once', { skip: !exe && 'needs PowerShell' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'tokens-'));
  try {
    const proj = join(root, 'c--Dev');
    const parent = 'aaaaaaaa-1111-2222-3333-444444444444';
    const other = 'bbbbbbbb-1111-2222-3333-444444444444';
    mkdirSync(join(proj, parent, 'subagents'), { recursive: true });
    mkdirSync(join(proj, other, 'subagents'), { recursive: true });
    // The parent mentions the repository; its two subagents share the first eight characters
    // ("agent-af") and never mention it. One of them repeats a reply id of the parent.
    writeFileSync(join(proj, `${parent}.jsonl`), [reply('m1', '2026-11-26T08:00:00Z', 1, 'cd C:/Dev/Liminal-homelab'), reply('m2', '2026-11-26T08:01:00Z', 2)].join('\n'));
    writeFileSync(join(proj, parent, 'subagents', 'agent-af42d1a50a5811148.jsonl'), [reply('m3', '2026-11-26T08:02:00Z', 3), reply('m1', '2026-11-26T08:00:00Z', 1)].join('\n'));
    writeFileSync(join(proj, parent, 'subagents', 'agent-af42d1a50a5811148.meta.json'), JSON.stringify({ description: 'Review the branch' }));
    writeFileSync(join(proj, parent, 'subagents', 'agent-af4728dedd3ebc58e.jsonl'), reply('m4', '2026-11-26T08:03:00Z', 4));
    // Another project's session and its subagent: never counted.
    writeFileSync(join(proj, `${other}.jsonl`), reply('o1', '2026-11-26T08:00:00Z', 50));
    writeFileSync(join(proj, other, 'subagents', 'agent-c0ffee00000000000.jsonl'), reply('o2', '2026-11-26T08:00:00Z', 60));
    const out = join(root, 'out');
    mkdirSync(out);

    const r = spawnSync(exe!, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-LogRoot', root, '-OutDir', out, '-From', '2026-11-20'], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr + r.stdout);

    const csv = readFileSync(join(out, 'token-usage.csv'), 'utf8').trim().split(/\r?\n/).map((l) => l.split('","').map((c) => c.replace(/^"|"$/g, '')));
    const head = csv[0];
    const rows = csv.slice(1).map((c) => Object.fromEntries(head.map((h, i) => [h, c[i]])));
    assert.deepEqual(rows.map((x) => [x.Session, x.Huvudsession, x.Totalt]), [
      ['aaaaaaaa', '', String(total(1) + total(2))],
      ['agent-af42d1a50a5811148', 'aaaaaaaa', String(total(3))], // m1 again is not counted twice
      ['agent-af4728dedd3ebc58e', 'aaaaaaaa', String(total(4))],
    ]);
    assert.equal(rows[1].Uppgift, 'Review the branch');

    const md = readFileSync(join(out, 'token-usage.md'), 'utf8');
    // With its subagents, the session is what ccusage reports for it.
    assert.match(md, new RegExp(`\\| \`aaaaaaaa\` \\| 2 \\| .* \\| ${(total(1 + 2 + 3 + 4)).toLocaleString('sv-SE').replace(/\s/g, ' ')} \\|`));
    assert.doesNotMatch(md, /bbbbbbbb|c0ffee/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
