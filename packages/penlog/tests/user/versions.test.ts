/** `updateMany` and `upsert` over logs that sign and seal, on two devices and with records that are closed. */
import { generateSigningKey, sha256Hex } from '@cosys/crypto';
import { versioned } from '@cosys/meta';
import {
  clientOf,
  contentOf,
  defineSchema,
  deletionRequest,
  Engine,
  type Access,
} from '@cosys/prismql';
import { expect, it } from 'vitest';

import { memoryEngine, memoryRemote, memoryVault, PenLog, signerOf } from '../../src/index.ts';

const ana = signerOf(generateSigningKey());
const bina = signerOf(generateSigningKey());
const seal = { kind: 'quorum', parties: [ana.author], need: 1 } as const;
const schema = defineSchema({
  plan: {
    concept: {
      ...{ name: 'plan', version: 1, metatype: 'organisational' },
      archetype: versioned('categorical'),
    },
    fields: { goal: { type: 'string' } },
    delete: 'deletionRequest',
    seal,
  },
  deletionRequest: { ...deletionRequest, seal },
});
let now = 0;
const stamp = (): number => ++now;
const open = (signer = ana, content = contentOf(schema), vault = memoryVault()) =>
  PenLog.open({ engine: memoryEngine(), vault, signer, door: () => null, content });
type Open = Awaited<ReturnType<typeof open>>;
const over = (log: Open, author = ana.author, access: Access = { may: () => true }) =>
  clientOf(
    new Engine({
      ...{ schema, store: log, access, now: stamp, authentic: () => true },
      hash: (t) => sha256Hex(new TextEncoder().encode(t)),
    }),
    author,
  );
const say = (goal: string, entity = 'p:1') => ({
  where: { entity },
  create: { goal },
  update: { goal },
});
const done = <T extends { kind: string }>(x: T): Exclude<T, { kind: 'refusal' }> => {
  if (x.kind === 'refusal') throw new Error(JSON.stringify(x));
  return x as never;
};
const count = async (log: Open): Promise<number> =>
  (await log.scan({ concepts: ['plan@1'] })).length;

it('a sealed log takes a batch whole or not at all', async () => {
  // Its reader refuses one body, which PrismQL knows nothing about.
  const read = contentOf(schema);
  const log = await open(ana, (concept, given) => {
    const { goal } = (given.body ?? {}) as { goal?: string };
    if (given.entity === 'p:3' && goal === 'fly') throw new Error('p:3 does not fly');
    return read(concept, given);
  });
  const db = over(log);
  for (const n of [1, 2, 3]) done(await db.plan.upsert(say('walk', `p:${n}`)));
  const o = done(await db.plan.updateMany({ data: { goal: 'run' }, asHeld: true }));
  expect(o.records).toHaveLength(3);
  expect(new Set(o.value.map((x) => x.id)).size).toBe(3);
  for (const [i, r] of o.records.entries())
    expect(r).toMatchObject({
      ...{ id: o.value[i]?.id, author: ana.author, body: { goal: 'run' } },
      refs: [{ role: 'supersedes', target: o.value[i]?.replaces }],
    });
  expect(await count(log)).toBe(6);
  await expect(db.plan.updateMany({ data: { goal: 'fly' }, asHeld: true })).rejects.toThrow(
    'p:3 does not fly',
  );
  expect(await count(log)).toBe(6);
});

it('two devices both upsert, then sync: both stand until one update replaces both', async () => {
  // Both can open what either wrote.
  const vault = memoryVault();
  const hers = await open(ana, contentOf(schema), vault);
  const his = await open(bina, contentOf(schema), vault);
  const [a, b] = [over(hers), over(his, bina.author)];
  const remote = memoryRemote();
  const sync = async (): Promise<void> => {
    for (const log of [hers, his]) await log.push(remote);
    for (const log of [hers, his]) await log.pull(remote);
  };
  const first = done(await a.plan.upsert(say('walk')));
  const second = done(await b.plan.upsert(say('run')));
  expect([first.did, second.did]).toEqual(['create', 'create']);
  await sync();
  for (const db of [a, b])
    expect(await db.plan.upsert(say('swim'))).toMatchObject({ code: 'forked' });
  done(
    await b.plan.update({
      where: { id: first.record.id, alsoReplaces: [second.record.id] },
      data: { goal: 'swim' },
    }),
  );
  await sync();
  expect(done(await a.plan.upsert(say('row')))).toMatchObject({ did: 'update' });
  expect(await count(hers)).toBe(4);
});

it('a current version that is closed is not taken for an absence', async () => {
  const log = await open();
  const db = over(log);
  const first = done(await db.plan.upsert(say('walk')));
  const second = done(await db.plan.upsert(say('run')));
  await log.redact([second.record.id], { stamp: stamp() });
  const before = await count(log);
  expect(await db.plan.upsert(say('swim'))).toMatchObject({ code: 'not-allowed' });
  expect(await count(log)).toBe(before);
  const none = done(await db.plan.updateMany({ data: { goal: 'swim' }, asHeld: true }));
  expect(none).toMatchObject({ value: [], closed: [second.record.id] });
  expect(first.did).toBe('create');
});

it('what was deleted stays so once the deletion is redacted', async () => {
  const log = await open();
  const db = over(log);
  const { id } = done(await db.plan.upsert(say('walk'))).value;
  const request = done(
    await db.deletionRequest.create({
      data: { entity: 'p:1', basis: 'legal', reason: 'an order', asks: 'everything' },
    }),
  ).value.id;
  const ending = done(await db.plan.delete({ where: { id }, request })).record.id;
  expect(await db.plan.upsert(say('run'))).toMatchObject({ code: 'deleted' });
  await log.redact([ending, request], { stamp: stamp() });
  expect(await db.plan.upsert(say('run'))).toMatchObject({ code: 'deleted' });
});
