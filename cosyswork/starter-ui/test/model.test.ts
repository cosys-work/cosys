import { createApp, defineRows, rows as listRows } from '@app/model';
import { createMemoryHost } from '@app/host-memory';
import { bytesToHex, generateSigningKey, signingPublicKey } from '@cosys/crypto';
import { expect, test } from 'vitest';

const person = () => {
  const seed = generateSigningKey();
  return { seed, key: bytesToHex(signingPublicKey(seed)) };
};
const titles = (app: ReturnType<typeof createApp>) => app.items().map(({ title, done }) => `${title}${done ? ' (done)' : ''}`);

test('what a person writes is there when the app opens again, under the same key', async () => {
  const host = createMemoryHost();
  const app = createApp(host);
  void app.send({ type: 'add', title: 'Milk' });
  await app.send({ type: 'add', title: ' Rice ' });
  await app.send({ type: 'toggle', id: app.items()[0]!.id });
  await app.send({ type: 'add', title: '  ' });
  expect(titles(app)).toEqual(['Milk (done)', 'Rice']);
  await app.send({ type: 'remove', id: app.items()[1]!.id });
  app.dispose();

  const again = createApp(createMemoryHost(await host.readSeed(), await host.readRows()));
  await again.settled();
  expect(titles(again)).toEqual(['Milk (done)']);
  // Nothing was changed or deleted to get there: two added, one replaced, one taken back.
  expect(host.rows.size).toBe(4);
  expect(new Set([...host.rows.values()].map(({ deviceId }) => deviceId)).size).toBe(1);
});

test('a damaged row is not shown, and the person is told', async () => {
  const host = createMemoryHost();
  const app = createApp(host);
  await app.send({ type: 'add', title: 'Milk' });
  const [row] = [...host.rows.values()];
  host.rows.set(row!.id, { ...row!, payload: row!.payload.replace('Milk', 'Silk') });
  const again = createApp(host);
  await again.settled();
  expect(titles(again)).toEqual([]);
  expect(again.problem()).toMatch(/1 rows? on this device/);
});

test('what could not be kept is not shown as if it were, and the next thing still works', async () => {
  const host = createMemoryHost();
  const app = createApp(host);
  await app.settled();
  host.fail = 'The disk is full.';
  await app.send({ type: 'add', title: 'Milk' });
  expect(app.problem()).toBe('The disk is full.');
  expect(titles(app)).toEqual([]);
  host.fail = null;
  await app.send({ type: 'add', title: 'Rice' });
  expect(app.problem()).toBeNull();
  expect(titles(app)).toEqual(['Rice']);
});

test('a device whose key cannot be read makes no new one', async () => {
  const host = createMemoryHost('00'.repeat(32));
  host.fail = 'The keychain is locked.';
  const app = createApp(host);
  await app.settled();
  expect(app.ready()).toBe(false);
  expect(app.problem()).toBe('The keychain is locked.');
  host.fail = null;
  expect(await host.readSeed()).toBe('00'.repeat(32));
  // Once the keychain is open, the next thing they do works, with no restart.
  expect(await app.send({ type: 'add', title: 'Milk' })).toBe(true);
  expect(titles(app)).toEqual(['Milk']);
  expect(app.problem()).toBeNull();
});

test('only the author of a row can replace it or take it back', () => {
  const [asha, bina] = [person(), person()];
  const milk = listRows.make(asha, [], 'list:item', { title: 'Milk', done: false });
  expect(() => listRows.make(bina, [milk], 'list:item', { title: 'Tea', done: false }, { replaces: milk.id })).toThrow(/only the author/);
  // Someone with a changed app can still write such a row, and sign it. It takes nothing away.
  const own = listRows.make(bina, [milk], 'list:item', { title: 'Tea', done: false });
  const forged = listRows.retract(bina, [milk, own], own.id);
  expect(listRows.current([milk, own, { ...forged, targetId: milk.id }], 'list:item').map(({ body }) => body.title)).toEqual(['Milk', 'Tea']);
  expect(listRows.isGenuine(milk)).toBe(true);
  expect(listRows.isGenuine({ ...milk, deviceId: bina.key })).toBe(false);
  expect(() => defineRows('x', {}).make(asha, [], 'x:none' as never, {} as never)).toThrow(/no kind/);
});
