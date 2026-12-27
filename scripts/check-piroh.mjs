// `deno run -A scripts/check-piroh.mjs`
//
// Syncs 500 rows between two devices through @cosys/piroh and @cosys/peer, over a `prelay` of its own,
// and has a stranger refused. PIROH_ADDON names a build of the addon and PRELAY one of the relay.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { bytesToHex } from '../packages/crypto/src/index.ts';
import { registerKinds } from '../packages/cosys-record/src/kinds.ts';
import {
  admitDevices, createIrohTransport, createMemoryStore, FULL_VIEW, identityFromSeed, irohEndpointId, runSession,
} from '../packages/peer/src/index.ts';
import { loadPiroh } from '../packages/piroh/src/index.ts';

let said = '';
const fail = (why) => {
  console.error(`✗ piroh: ${why}\n${said}`);
  process.exit(1);
};
const within = (ms, work, what) =>
  Promise.race([work, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms))]);

const binding = loadPiroh() ?? fail('set PIROH_ADDON to a build of the addon');
const folder = mkdtempSync(join(tmpdir(), 'cosys-piroh-'));
const config = join(folder, 'relay.toml');
// The address is IPv4 because the one it takes by itself, [::], does not answer IPv4 on Windows.
const at4 = process.env.RELAY_BIND ?? '127.0.0.1:3340';
writeFileSync(config, `http_bind_addr = "${at4}"\n[access]\nmode = "everyone"\n`);
const relay = spawn(process.env.PRELAY ?? 'prelay', ['--dev', '--config-path', config], { stdio: ['ignore', 'pipe', 'pipe'] });
relay.on('error', (error) => fail(`the relay did not start: ${error.message}`));
for (const out of [relay.stdout, relay.stderr]) out.on('data', (text) => (said += text));
for (let tries = 0; !said.includes('relay listening'); tries += 1) {
  if (tries > 200) fail('the relay did not start');
  await new Promise((resolve) => setTimeout(resolve, 100));
}

try {
  registerKinds('notes', { note: { travels: true } });
  const [a, b, stranger] = ['a', 'b', 'c'].map((id, n) => identityFromSeed(id, new Uint8Array(32).fill(n + 1)));
  const known = new Map([a, b].map((who) => [irohEndpointId(who), who.publicKey]));
  const join = (identity) =>
    createIrohTransport({
      binding,
      identity,
      relayUrl: 'http://127.0.0.1:3340',
      identify: async (endpointId) => known.get(endpointId) ?? null,
      resolve: async (key) => [...known].find(([, held]) => bytesToHex(held) === bytesToHex(key))?.[0] ?? null,
    });
  const [left, right] = await within(30_000, Promise.all([join(a), join(b)]), 'binding');

  const at = new Date().toISOString();
  const rows = Array.from({ length: 500 }, (_, n) => ({
    id: `01HF7YAT00000000000000${1000 + n}`, kind: 'note', occurredAt: at, recordedAt: at, deviceId: 'a', source: 'manual',
    supersedesId: null, targetId: null, payload: JSON.stringify({ text: 'x'.repeat(900), n }),
  }));
  const answering = right.accept()[Symbol.asyncIterator]();
  const answered = answering.next().then(({ value }) =>
    runSession(value, { identity: b, store: createMemoryStore(), view: null, authors: true, admit: admitDevices(['a']), isInitiator: false }));
  const dialled = left.connect(b.publicKey).then((stream) =>
    runSession(stream, { identity: a, store: createMemoryStore(rows), view: FULL_VIEW, authors: true, admit: admitDevices(['b']), isInitiator: true }));
  const [sent, taken] = await within(60_000, Promise.all([dialled, answered]), 'the sync');
  if (sent.status !== 'complete' || taken.status !== 'complete' || taken.received.inserted !== 500)
    fail(`${sent.status}, ${taken.status}, ${taken.received.inserted} rows`);

  answering.next().catch(() => {});
  const unknown = await within(30_000, join(stranger), 'binding');
  const outcome = await within(30_000, unknown.connect(b.publicKey).then(async (stream) => {
    await stream.send(new Uint8Array([1]));
    for await (const _ of stream.receive()) return 'was answered';
    return 'refused';
  }).catch(() => 'refused'), 'refusing a stranger');
  if (outcome !== 'refused') fail(`a stranger ${outcome}`);
  console.log(`✓ piroh: 500 rows, ${sent.path}, and a stranger refused`);
} catch (error) {
  fail(error.message);
} finally {
  relay.kill();
  rmSync(folder, { recursive: true, force: true });
}
process.exit(0);
