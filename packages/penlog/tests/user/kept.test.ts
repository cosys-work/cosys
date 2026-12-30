/** What an engine keeps of a log from one read to the next, when content is taken away or another program writes. */
import { generateSigningKey, sha256Hex } from '@cosys/crypto';
import { clientOf, contentOf, defineSchema, Engine, type HasStore } from '@cosys/prismql';
import { expect, it } from 'vitest';

import { memoryEngine, memoryRemote, memoryVault, PenLog, signerOf } from '../../src/index.ts';

const ana = signerOf(generateSigningKey());
const bina = signerOf(generateSigningKey());
const schema = defineSchema({
  reading: {
    concept: { version: 1, metatype: 'organisational', name: 'reading', archetype: 'numerical' },
    fields: { degrees: { type: 'number' } },
  },
});
const over = (store: HasStore, author = ana.author) =>
  clientOf(
    new Engine({
      schema,
      store,
      access: { may: () => true },
      hash: (t) => sha256Hex(new TextEncoder().encode(t)),
      now: () => 1,
      authentic: () => true,
    }),
    author,
  );
const degrees = async (db: ReturnType<typeof over>, where = {}): Promise<number[]> => {
  const r = await db.reading.findMany({ where });
  if (r.kind !== 'response') throw new Error(JSON.stringify(r));
  return r.value.map((x) => x.degrees).sort();
};
const reading = (stamp: number, n: number, entity = 'house:1') => ({
  ...{ concept: 'reading@1', stamp, entity, refs: [], body: { degrees: n } },
});

it('forgets what was redacted before the next read, and sees what another program wrote', async () => {
  const [engine, vault] = [memoryEngine(), memoryVault()];
  const open = () =>
    PenLog.open({ engine, vault, signer: ana, door: () => null, content: contentOf(schema) });
  const [log, other] = [await open(), await open()];
  const db = over(log);
  const [first] = await log.append([reading(1, 1), reading(2, 2, 'house:2')]);
  expect(await degrees(db)).toEqual([1, 2]);
  expect(await degrees(db, { entity: 'house:2' })).toEqual([2]);
  await other.append([reading(3, 3)]);
  expect(await degrees(db)).toEqual([1, 2, 3]);
  expect(await degrees(db, { entity: 'house:1' })).toEqual([1, 3]);
  await log.cut('reading@1');
  await log.append([reading(4, 4)]);
  expect(await degrees(db)).toEqual([1, 2, 3, 4]);
  await log.redact([first as string], { stamp: 5 });
  expect(await degrees(db)).toEqual([2, 3, 4]);
  expect(await degrees(db, { entity: 'house:1' })).toEqual([3, 4]);
});

it('reads only the new record after a write', async () => {
  const log = await PenLog.open({
    ...{ engine: memoryEngine(), vault: memoryVault(), signer: ana },
    ...{ door: () => null, content: contentOf(schema) },
  });
  const { store } = log;
  const whole: unknown[] = [];
  const db = over({
    ...store,
    scan: (s) => {
      if (s.concepts?.includes('reading@1')) whole.push(s);
      return store.scan(s);
    },
  });
  for (let n = 1; n <= 5; n++) {
    await log.append([reading(n, n)]);
    expect(await degrees(db)).toHaveLength(n);
  }
  expect(whole).toHaveLength(1);
});

it('shows a record once its key has come', async () => {
  const remote = memoryRemote();
  const make = (signer: typeof ana) =>
    PenLog.open({
      ...{ engine: memoryEngine(), vault: memoryVault(), signer },
      ...{ door: () => null, content: contentOf(schema) },
    });
  const [log, phone] = [await make(ana), await make(bina)];
  const ids = await log.append([reading(1, 1), reading(2, 2)]);
  await log.push(remote);
  await phone.pull(remote);
  const db = over(phone, bina.author);
  expect(await degrees(db)).toEqual([]);
  await phone.accept(await log.keys(ids.slice(0, 1)));
  expect(await degrees(db)).toEqual([1]);
  await phone.accept(await log.keys(ids.slice(1)));
  expect(await degrees(db)).toEqual([1, 2]);
});
