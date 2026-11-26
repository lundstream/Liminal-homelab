// Integration tests of log collection and analysis against real systems (item 13).
// - LIMINAL_IT_SSH=1: the dev Debian container (no journald: collection must say so
//   and still succeed) and the dev Docker host (real container logs, demultiplexed).
// - LIMINAL_IT_OLLAMA=http://host:11434 and LIMINAL_IT_OLLAMA_MODEL=<model already on
//   that server>: one real analysis of a small synthetic digest through the native API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPair } from '../lib/sshkeys';
import { sshConnect, type SshSession } from '../transport/ssh';
import { DockerApi } from '../transport/docker-api';
import { collectDockerLogs, collectLinuxLogs } from './logs';
import { chat } from '../modules/log-analysis/backends';
import { buildUserMessage, parseAnswer, SYSTEM_PROMPT } from '../modules/log-analysis/prompt';
import { reduce } from '../modules/log-analysis/reduce';
import type { ModuleApi } from '../modules/api';
import { createTestContext } from '../test/helpers';
import { llmChat, saveLlmConfig } from '../services/llm';

const ssh = process.env.LIMINAL_IT_SSH === '1';
const ollama = process.env.LIMINAL_IT_OLLAMA;
const ollamaModel = process.env.LIMINAL_IT_OLLAMA_MODEL;
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');
const window = { since: new Date(Date.now() - 86400_000), until: new Date(), maxLines: 5000, maxBytes: 2_000_000, timeoutMs: 60_000 };

async function connect(port: number): Promise<SshSession> {
  const pair = generateKeyPair('liminal-it-logs');
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');
  let hostKey = '';
  try {
    await sshConnect({ host: '127.0.0.1', port, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: null });
  } catch (e) {
    hostKey = (e as { hostKey: string }).hostKey;
  }
  return sshConnect({ host: '127.0.0.1', port, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: hostKey });
}

test('real Debian container without journald: collection succeeds and says so', { skip: !ssh && 'set LIMINAL_IT_SSH=1' }, async () => {
  const s = await connect(2222);
  try {
    const r = await collectLinuxLogs(s, window);
    assert.match(String(r.facts.journal), /no journal files/);
    assert.equal(typeof r.facts.uptimeSeconds, 'number');
    console.log(`  debian: ${r.lines.length} lines, facts ${JSON.stringify(r.facts)}`);
  } finally {
    s.close();
  }
});

test('real Docker host: container logs read, demultiplexed and filtered', { skip: !ssh && 'set LIMINAL_IT_SSH=1', timeout: 120_000 }, async () => {
  const s = await connect(2223);
  try {
    const docker = new DockerApi(s);
    await docker.connect();
    // A container that writes one normal and two problem lines, then exits with an error.
    const name = `liminal-logs-it-${Date.now()}`;
    await docker.json('POST', `/images/create?fromImage=alpine&tag=3.20`, undefined, { timeoutMs: 120_000 }).catch(() => undefined);
    const created = await docker.json<{ Id: string }>('POST', `/containers/create?name=${name}`, {
      Image: 'alpine:3.20', Cmd: ['sh', '-c', 'echo all good; echo "ERROR: could not open /data/db" >&2; echo "warning: slow disk"; exit 3'],
    });
    await docker.raw('POST', `/containers/${created.Id}/start`);
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const r = await collectDockerLogs(docker, { ...window, until: new Date(Date.now() + 60_000) });
      const mine = r.lines.filter((l) => l.source === `container/${name}`);
      assert.deepEqual(mine.map((l) => l.text).sort(), ['Container exited with code 3', 'ERROR: could not open /data/db', 'warning: slow disk']);
      assert.ok(mine.find((l) => l.text.startsWith('ERROR'))!.ts, 'Docker timestamps are kept');
      console.log(`  docker: ${r.lines.length} lines over ${r.facts.containers} containers`);
    } finally {
      await docker.raw('DELETE', `/containers/${created.Id}?force=1`);
    }
  } finally {
    s.close();
  }
});

/** The module API's llm for the test: the core's own call, with the model saved as the owner would (item 33). */
async function coreLlm(base: string, model: string): Promise<{ api: ModuleApi; close: () => Promise<void> }> {
  const ctx = await createTestContext();
  await saveLlmConfig(ctx, null, { kind: 'ollama', url: base, model, contextSize: 8192, maxTokens: 4096 });
  return { api: { llm: { chat: (r: Parameters<ModuleApi['llm']['chat']>[0]) => llmChat(ctx, r) } } as unknown as ModuleApi, close: () => ctx.close() };
}

test('real Ollama: one analysis through the native API with num_ctx and think: false', { skip: !(ollama && ollamaModel) && 'set LIMINAL_IT_OLLAMA and LIMINAL_IT_OLLAMA_MODEL', timeout: 10 * 60_000 }, async () => {
  const at = (m: number) => new Date(Date.UTC(2026, 10, 20, 0, 0) + m * 60_000).toISOString();
  const lines = [
    ...Array.from({ length: 48 }, (_, i) => ({ source: 'smartd.service', ts: at(i * 30), level: 'warning', text: 'Device: /dev/sda [SAT], 8 Currently unreadable (pending) sectors' })),
    ...Array.from({ length: 3 }, (_, i) => ({ source: 'kernel', ts: at(100 + i * 200), level: 'error', text: `EXT4-fs warning (device sda1): ext4_end_bio:343: I/O error 10 writing to inode ${1000 + i}` })),
    { source: 'cron.service', ts: at(5), level: 'warning', text: 'pam_unix(cron:session): session opened for user root' },
  ];
  const patterns = reduce(lines, []);
  const digest = { targetId: 't', targetName: 'test-vm', targetKind: 'linux', day: '2026-11-20', collectedAt: at(1440), since: at(0), until: at(1440), lines: lines.length, truncated: false, facts: {}, patterns };
  const req = buildUserMessage(digest, { os: 'Debian GNU/Linux 13', kernel: '6.12', uptimeSeconds: 864000, pendingUpdates: 0, securityUpdates: 0, rebootRequired: false, roles: [], collectedAt: null }, 20_000, null);
  const started = Date.now();
  const llm = await coreLlm(ollama!, ollamaModel!);
  const text = await chat(llm.api, SYSTEM_PROMPT, [{ role: 'user', content: req.user }]).finally(() => llm.close());
  const parsed = parseAnswer(text, new Set(req.included));
  console.log(`  ollama ${ollamaModel}: ${((Date.now() - started) / 1000).toFixed(1)} s, ${parsed.findings.length} finding(s), ${parsed.dropped} dropped`);
  for (const f of parsed.findings) console.log(`    [${f.severity}] ${f.title}: ${f.action}`);
  assert.ok(Array.isArray(parsed.findings));
});
