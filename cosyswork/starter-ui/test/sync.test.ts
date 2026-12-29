/** People who share a list: over their own network, and through a real relay on this computer. */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createMemoryHost, createNetwork, type MemoryHost } from '@app/host-memory';
import { createApp, type App } from '@app/model';
import { openRelay } from '@app/relay';
import { createSync, openDevice } from '@app/sync';
import { requestSchema } from '@app/sync/relay';
import { dialWebSocket } from '@app/contract';
import { afterEach, expect, test } from 'vitest';

import { pair, syncBoth, until } from './devices.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const titles = (app: App) => app.items().map(({ title, done }) => `${title}${done ? ' (done)' : ''}`);
const how = (app: App) => app.people().map((person) => `${person.name}: ${person.how}`);
async function open(name: string, host: MemoryHost, { relay = '', auto = false } = {}): Promise<App> {
  const app = createApp(host, { auto });
  cleanups.push(() => app.dispose());
  await app.settled();
  if (app.name() === '') expect(await app.send({ type: 'introduce', name, relay })).toBe(true);
  return app;
}
async function startRelay(serves: string[] | null = null) {
  const folder = mkdtempSync(join(tmpdir(), 'relay-'));
  const relay = await openRelay({ port: 0, folder, serves });
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }), () => relay.close());
  return { ...relay, folder, url: `ws://localhost:${relay.port}` };
}

test('two devices on one network pair, and then keep each other up to date by themselves', async () => {
  const network = createNetwork();
  const asha = await open('Asha', createMemoryHost({ on: network.join() }), { auto: true });
  const bina = await open('Bina', createMemoryHost({ on: network.join() }), { auto: true });
  await asha.send({ type: 'add', title: 'Milk' });
  await pair(asha, bina);
  await until(() => titles(bina).length === 1 && asha.people().length === 1);
  await bina.send({ type: 'toggle', id: bina.items()[0]!.id });
  await until(() => titles(asha)[0] === 'Milk (done)');
  await until(() => how(asha)[0] === 'Bina: live' && how(bina)[0] === 'Asha: live');
  expect(bina.items()[0]!.mine).toBe(false);
});

test('when the numbers differ, nothing is shared', async () => {
  const network = createNetwork();
  const asha = await open('Asha', createMemoryHost({ on: network.join() }));
  const bina = await open('Bina', createMemoryHost({ on: network.join() }));
  await asha.send({ type: 'add', title: 'Milk' });
  await pair(asha, bina, false);
  await syncBoth(asha, bina);
  expect([asha.people(), bina.people(), titles(bina)]).toEqual([[], [], []]);
});

test('through a relay: live when both are there, and a sealed letter when one is off', async () => {
  const relay = await startRelay();
  const [forAsha, forBina] = [createMemoryHost(), createMemoryHost()];
  const asha = await open('Asha', forAsha, { relay: relay.url });
  const bina = await open('Bina', forBina, { relay: relay.url });
  await pair(asha, bina);
  await asha.send({ type: 'add', title: 'Milk' });
  await syncBoth(asha, bina);
  expect([titles(bina), how(asha)]).toEqual([['Milk'], ['Bina: live']]);

  bina.dispose();
  await asha.send({ type: 'add', title: 'Rice' });
  await asha.sync();
  expect(how(asha)).toEqual(['Bina: mail']);
  await asha.send({ type: 'add', title: 'Tea' });
  await asha.sync();
  asha.dispose();
  const letters = () => readdirSync(join(relay.folder, bina.key()));
  expect(letters()).toHaveLength(1); // the second took the place of the first, and holds both items
  const letter = readFileSync(join(relay.folder, bina.key(), letters()[0]!), 'latin1');
  for (const word of ['Rice', 'Tea', 'Asha', 'list:item']) expect(letter).not.toContain(word);

  const later = await open('Bina', forBina);
  await later.sync();
  expect(titles(later)).toEqual(['Milk', 'Rice', 'Tea']);
  expect(letters()).toEqual([]);
}, 30_000);

test('someone who is no longer shared with gets nothing new, and keeps what they had', async () => {
  const network = createNetwork();
  const asha = await open('Asha', createMemoryHost({ on: network.join() }));
  const bina = await open('Bina', createMemoryHost({ on: network.join() }));
  await pair(asha, bina);
  await asha.send({ type: 'add', title: 'Milk' });
  await syncBoth(asha, bina);
  await asha.send({ type: 'stop', person: bina.key() });
  await asha.send({ type: 'add', title: 'Secret' });
  await syncBoth(asha, bina);
  expect(titles(bina)).toEqual(['Milk']);
  expect(asha.people()).toEqual([]);
});

test('what a person writes reaches someone they never met, but not how to reach that person', async () => {
  const network = createNetwork();
  const hosts = [1, 2, 3].map(() => createMemoryHost({ on: network.join() }));
  const [asha, bina, chand] = [await open('Asha', hosts[0]!), await open('Bina', hosts[1]!), await open('Chand', hosts[2]!)];
  await pair(asha, bina);
  await pair(bina, chand);
  await asha.send({ type: 'add', title: 'Milk' });
  await syncBoth(asha, bina);
  await syncBoth(bina, chand);
  expect(titles(chand)).toEqual(['Milk']);
  const authors = [...hosts[2]!.rows.values()].filter(({ kind }) => kind === 'cosy:card').map(({ deviceId }) => deviceId);
  expect(authors.sort()).toEqual([bina.key(), chand.key()].sort());
});

test('a connection may drop after any message, and the next sync makes up for it', async () => {
  const network = createNetwork();
  const asha = await open('Asha', createMemoryHost({ on: network.join() }));
  const bina = await open('Bina', createMemoryHost({ on: network.join() }));
  await pair(asha, bina);
  await syncBoth(asha, bina);
  for (let after = 0; after < 24; after += 1) {
    await asha.send({ type: 'add', title: `a${after}` });
    await bina.send({ type: 'add', title: `b${after}` });
    network.cutAfter = after;
    await asha.sync();
    network.cutAfter = null;
    await syncBoth(asha, bina);
    expect(titles(asha)).toHaveLength(2 * (after + 1));
    expect(titles(bina)).toEqual(titles(asha));
  }
}, 30_000);

test('a row that its named author did not sign is not taken', async () => {
  const network = createNetwork();
  const bina = await open('Bina', createMemoryHost({ on: network.join() }));
  // A device with a changed app: it alters what it sends.
  const device = await openDevice(createMemoryHost({ on: network.join() }));
  let forge = false;
  const store = {
    ...device.store,
    rowsSince: async (...asked: Parameters<typeof device.store.rowsSince>) =>
      (await device.store.rowsSince(...asked)).map((row) => (forge ? { ...row, payload: row.payload.replace('Milk', 'Silk') } : row)),
  };
  const { rows } = await import('@app/model');
  const sync = createSync({ ...device, store }, { passOn: true, auto: false });
  cleanups.push(() => sync.dispose());
  await sync.start();
  await sync.introduce({ name: 'Eve' });
  await bina.send({ type: 'invite' });
  const step = bina.pairing();
  await sync.join(step.at === 'invited' ? step.invite : '');
  await until(() => bina.pairing().at === 'comparing');
  await sync.answer(true);
  await bina.send({ type: 'compared', same: true });
  await device.write((held) => rows.make(device.author, held, 'list:item', { title: 'Milk' }));
  forge = true;
  await sync.sync();
  expect(titles(bina)).toEqual([]);
  forge = false;
  await sync.sync();
  await bina.sync();
  expect(titles(bina)).toEqual(['Milk']);
});

test('the relay does nothing for a device that cannot prove its key, or that it does not serve', async () => {
  const known = await open('Asha', createMemoryHost());
  const relay = await startRelay([known.key()]);
  const ask = async (make: (nonce: string) => object) => {
    const wire = await dialWebSocket(relay.url);
    const { nonce } = JSON.parse((await wire.next()) as string);
    await wire.send(JSON.stringify(make(nonce)));
    const said = await wire.next();
    wire.close();
    return said;
  };
  for (const what of ['wait', 'collect'] as const) {
    const request = requestSchema.parse({ do: what, key: known.key(), signature: Buffer.alloc(64).toString('base64') });
    expect(await ask(() => request)).toMatch(/signature is not right/);
  }
  expect(await ask(() => ({ do: 'meet', to: 'ab'.repeat(32) }))).toMatch(/does not serve/);
  expect(await ask(() => ({ nonsense: true }))).toBeNull();
});
