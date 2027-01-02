/** The rules for ending a record at a request, over a sealed and a plain log. Written from the rules, not from the code. */
import { generateSigningKey, sha256Hex } from '@cosys/crypto';
import { versioned, type Rec } from '@cosys/meta';
import {
  clientOf,
  contentOf,
  deletionRequest,
  defineSchema,
  Engine,
  type Access,
} from '@cosys/prismql';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  flatFrontier,
  heads,
  memoryEngine,
  memoryRemote,
  memoryVault,
  PenLog,
  signerOf,
} from '../../src/index.ts';

const ana = signerOf(generateSigningKey());
const bina = signerOf(generateSigningKey());
const about = { version: 1, metatype: 'organisational' } as const;
const seal = { kind: 'quorum', parties: [ana.author], need: 1 } as const;
const schema = defineSchema({
  reading: {
    concept: { ...about, name: 'reading', archetype: versioned('numerical') },
    fields: { degrees: { type: 'number' } },
    delete: 'deletionRequest',
    seal,
  },
  deletionRequest: { ...deletionRequest, seal },
});
const REQUEST = 'deletion-request@1';
const anyone: Access = { may: () => true };
/** Bina may write about house:1 only. */
const limited: Access = {
  may: (key, ability, entity) => key !== bina.author || ability === 'read' || entity === 'house:1',
};

let now = 0;
beforeEach(() => {
  now = 0;
});
// The names a test uses are looked up at run time, so the file runs before the API has them all.

const db = (log: any, access = anyone, key = ana.author): any =>
  clientOf(
    new Engine({
      schema,
      store: log,
      access,
      hash: (t) => sha256Hex(new TextEncoder().encode(t)),
      now: () => ++now,
      authentic: () => true,
    }),
    key,
  );
const sealed = (signer = ana, vault = memoryVault()): Promise<any> =>
  PenLog.open({
    engine: memoryEngine(),
    vault,
    signer,
    door: () => null,
    content: contentOf(schema),
  } as any) as Promise<any>;
const plain = (): Promise<any> =>
  PenLog.open({ engine: memoryEngine(), door: () => null } as any) as Promise<any>;

const reading = (degrees: number, entity = 'house:1', refs: Rec['refs'] = []) => ({
  concept: 'reading@1',
  entity,
  stamp: ++now,
  body: { degrees },
  refs,
});
const request = (asks: readonly string[], entity = 'house:1') => ({
  ...{ concept: REQUEST, entity, stamp: ++now, body: { basis: 'legal', reason: 'an order' } },
  refs: asks.map((target) => ({ role: 'asks', target })),
});
const ending = (target: string, answers: string, entity = 'house:1') => ({
  ...{ concept: 'reading@1', entity, stamp: ++now, body: null },
  refs: [
    { role: 'retracts', target },
    { role: 'answers', target: answers },
  ],
});
const add = async (log: any, draft: unknown): Promise<string> => (await log.append([draft]))[0];
const close = (log: any, id: string) => log.redact([id], { stamp: ++now });
const read = async (q: any, where?: unknown) =>
  q.reading.findMany({ asHeld: true, ...(where ? { where } : {}) });
const live = async (q: any): Promise<number[]> => {
  const r = await read(q);
  if (r.kind !== 'response') throw new Error(JSON.stringify(r));
  return r.value.map((x: any) => x.degrees).sort((a: number, b: number) => a - b);
};

describe('what a request covers', () => {
  it('is what it lists, and nothing else of the same entity', async () => {
    const log = await sealed();
    const [a, b] = [await add(log, reading(1)), await add(log, reading(2))];
    const r = await add(log, request([a]));
    await add(log, ending(a, r));
    expect(await live(db(log))).toEqual([2]);
    await add(log, ending(b, r));
    expect(await live(db(log))).toEqual([2]);
  });

  it('is everything up to its own time when it says so, of that entity alone', async () => {
    const log = await sealed();
    const [a, other] = [await add(log, reading(1)), await add(log, reading(2, 'house:2'))];
    const r = await add(log, request(['*']));
    const after = await add(log, reading(3));
    for (const id of [a, other, after]) await add(log, ending(id, r));
    expect(await live(db(log))).toEqual([2, 3]);
  });

  it('is nothing when it lists nothing, or lists records and everything', async () => {
    const log = await sealed();
    const a = await add(log, reading(1));
    for (const asks of [[], [a, '*']]) await add(log, ending(a, await add(log, request(asks))));
    expect(await live(db(log))).toEqual([1]);
  });
});

describe('what a closed record still does', () => {
  it('keeps ended what was ended, whichever of the two is closed', async () => {
    for (const which of ['request', 'ending'] as const) {
      const log = await sealed();
      const [a] = [await add(log, reading(1)), await add(log, reading(2))];
      const r = await add(log, request([a]));
      const e = await add(log, ending(a, r));
      await close(log, which === 'request' ? r : e);
      expect(await live(db(log)), which).toEqual([2]);
      expect((await read(db(log))).closed, which).toContain(which === 'request' ? r : e);
    }
  });

  it('keeps replaced what was replaced', async () => {
    const log = await sealed();
    const a = await add(log, reading(1));
    const newer = await add(log, reading(5, 'house:1', [{ role: 'supersedes', target: a }]));
    expect(await live(db(log))).toEqual([5]);
    await close(log, newer);
    expect(await live(db(log))).toEqual([]);
    expect((await read(db(log))).closed).toContain(newer);
  });

  it('covers no more than it did open: a request that is open is held to the record, not to the closed ending', async () => {
    for (const asks of ['listed', '*']) {
      const log = await sealed();
      const [mine, other] = [await add(log, reading(1)), await add(log, reading(2, 'house:2'))];
      const r = await add(log, request([asks === '*' ? '*' : mine]));
      const e = await add(log, ending(other, r));
      expect(await live(db(log)), asks).toEqual([1, 2]);
      await close(log, e);
      expect(await live(db(log)), asks).toEqual([1, 2]);
    }
  });

  it('is never silent: a closed request for everything that counts for another entity is named', async () => {
    const log = await sealed();
    await add(log, reading(1));
    const other = await add(log, reading(2, 'house:2'));
    const r = await add(log, request(['*']));
    await add(log, ending(other, r, 'house:2'));
    expect(await live(db(log))).toEqual([1, 2]);
    await close(log, r);
    const answer = await read(db(log));
    if (answer.kind === 'response' && answer.value.length < 2) expect(answer.closed).toContain(r);
  });

  it('voids a deletion whose closed request for everything came from someone with no say, and no other', async () => {
    const vault = memoryVault();
    const [log, hers, remote] = [
      await sealed(ana, vault),
      await sealed(bina, vault),
      memoryRemote(),
    ];
    const mine = await add(log, reading(1));
    const other = await add(log, reading(2, 'house:2'));
    const r = await add(hers, request(['*']));
    await add(hers, ending(mine, r));
    // Ana may write about both, and files hers under the record's own entity.
    await add(log, ending(other, r, 'house:2'));
    await close(hers, r);
    await hers.push(remote);
    await log.pull(remote);
    expect(await live(db(log, limited))).toEqual([2]);
  });

  it('is judged for each record it names, so one it may not touch does not bring back the other', async () => {
    const vault = memoryVault();
    const [log, hers, remote] = [
      await sealed(ana, vault),
      await sealed(bina, vault),
      memoryRemote(),
    ];
    const mine = await add(log, reading(1));
    const other = await add(log, reading(2, 'house:2'));
    const both = [mine, other].map((target) => ({ role: 'supersedes', target }));
    const newer = await add(hers, reading(9, 'house:1', both));
    await hers.push(remote);
    await log.pull(remote);
    expect(await live(db(log, limited))).toEqual([2, 9]);
    await close(hers, newer);
    await hers.push(remote);
    await log.pull(remote);
    expect(await live(db(log, limited))).toEqual([2]);
    expect((await read(db(log, limited))).closed).toEqual([newer]);
    expect(await read(db(log, limited), { entity: 'house:1' })).toMatchObject({ value: [] });
  });

  it('asks for no more than its author might, also when it lists the record', async () => {
    const vault = memoryVault();
    const [log, hers, remote] = [
      await sealed(ana, vault),
      await sealed(bina, vault),
      memoryRemote(),
    ];
    const other = await add(log, reading(2, 'house:2'));
    const r = await add(hers, request([other]));
    await add(log, ending(other, r, 'house:2'));
    await hers.push(remote);
    await log.pull(remote);
    expect(await live(db(log, limited))).toEqual([2]);
    await close(hers, r);
    await hers.push(remote);
    await log.pull(remote);
    expect(await live(db(log, limited))).toEqual([2]);
  });

  it('gives nobody a right over an entity that they may not write about', async () => {
    for (const how of ['ending', 'newer'] as const) {
      const vault = memoryVault();
      const [log, hers, remote] = [
        await sealed(ana, vault),
        await sealed(bina, vault),
        memoryRemote(),
      ];
      const other = await add(log, reading(2, 'house:2'));
      const r = await add(hers, request([other]));
      const bad = await add(
        hers,
        how === 'ending'
          ? ending(other, r)
          : reading(9, 'house:1', [{ role: 'supersedes', target: other }]),
      );
      await close(hers, bad);
      await close(hers, r);
      await hers.push(remote);
      await log.pull(remote);
      expect(await live(db(log, limited)), how).toEqual([2]);
    }
  });
});

describe('the order in which records arrive', () => {
  it('changes nothing', async () => {
    const rec = (id: string, d: any): Rec => ({ id, author: 'ana', ...d });
    const all = [
      rec('a', reading(1)),
      rec('b', reading(2)),
      rec('r', request(['a'])),
      rec('ea', ending('a', 'r')),
      rec('eb', ending('b', 'r')),
    ];
    const orders = (xs: Rec[]): Rec[][] =>
      xs.length < 2
        ? [xs]
        : xs.flatMap((x, i) => orders(xs.filter((_, j) => j !== i)).map((o) => [x, ...o]));
    const seen = new Set<string>();
    for (const order of orders(all)) {
      const log = await plain();
      for (const r of order) await log.append([r]);
      seen.add(JSON.stringify(await live(db(log))));
    }
    expect([...seen]).toEqual(['[2]']);
  });
});

describe('writing through PrismQL', () => {
  const said = { entity: 'house:1', basis: 'legal', reason: 'an order' };
  it('refuses a request that lists nothing, and a deletion that the request does not cover', async () => {
    const q = db(await sealed());
    const make = async (degrees: number, entity = 'house:1') =>
      (await q.reading.create({ data: { entity, degrees } })).record.id;
    const [a, b, other] = [await make(1), await make(2), await make(3, 'house:2')];
    for (const asks of [undefined, [], ['*'], [a, '*']])
      expect(
        (await q.deletionRequest.create({ data: { ...said, ...(asks && { asks }) } })).kind,
        String(asks),
      ).toBe('refusal');
    const listed = (await q.deletionRequest.create({ data: { ...said, asks: [a] } })).record;
    expect(listed.refs).toEqual([{ role: 'asks', target: a }]);
    expect((await q.reading.delete({ where: { id: b }, request: listed.id })).kind).toBe('refusal');
    expect((await q.reading.delete({ where: { id: a }, request: listed.id })).kind).toBe('effect');
    const all = (await q.deletionRequest.create({ data: { ...said, asks: 'everything' } })).record;
    expect(all.refs).toEqual([{ role: 'asks', target: '*' }]);
    const later = await make(4);
    expect((await q.reading.delete({ where: { id: other }, request: all.id })).kind).toBe(
      'refusal',
    );
    expect((await q.reading.delete({ where: { id: later }, request: all.id })).kind).toBe(
      'refusal',
    );
    expect((await q.reading.delete({ where: { id: b }, request: all.id })).kind).toBe('effect');
    expect(await live(q)).toEqual([3, 4]);
  });
});

describe('the latest version', () => {
  const ref = (role: string, target: string) => ({ role, target });
  const latestOf = async (log: any, entity: string): Promise<string[]> => {
    const { value } = await heads(log, { concept: 'reading@1', entity });
    return value.map((r) => r.id).sort();
  };

  it('is not one that was deleted, nor the record that deleted it', async () => {
    const log = await sealed();
    const first = await add(log, reading(1));
    const second = await add(log, reading(2, 'house:1', [ref('supersedes', first)]));
    const written = now;
    await add(log, ending(second, await add(log, request([second]))));
    // The version before it does not come back.
    expect(await latestOf(log, 'house:1')).toEqual([]);
    const { value } = await flatFrontier(log, { concept: 'reading@1' });
    expect(value.rows).toEqual([]);
    const third = await add(log, reading(3));
    expect(await latestOf(log, 'house:1')).toEqual([third]);
    // Before that was asked for, the second was in force.
    const then = { concept: 'reading@1', entity: 'house:1', asOf: written };
    expect((await heads(log, then)).value.map((x) => x.id)).toEqual([second]);
  });

  it('is in force until the request is there, and says what it was read from', async () => {
    const log = await plain();
    const own = (id: string, draft: object) => log.append([{ ...draft, id, author: 'ana' }]);
    await own('reading', reading(1));
    const asks = request(['reading']);
    await own('ending', ending('reading', 'request'));
    const waiting = await heads(log, { concept: 'reading@1', entity: 'house:1' });
    expect(waiting.value.map((x) => x.id)).toEqual(['reading']);
    await own('request', asks);
    const done = await heads(log, { concept: 'reading@1', entity: 'house:1' });
    expect(done.value).toEqual([]);
    expect(done.cut.digest).not.toBe(waiting.cut.digest);
  });

  it('stays when the deletion is about another entity, or its request asks for two things at once', async () => {
    const log = await sealed();
    const id = await add(log, reading(1));
    const request1 = await add(log, request([id]));
    await add(log, ending(id, request1, 'house:2'));
    await add(log, ending(id, await add(log, request([id, '*']))));
    expect(await latestOf(log, 'house:1')).toEqual([id]);
    expect(await live(db(log))).toEqual([1]);
    const { value } = await flatFrontier(log, { concept: 'reading@1' });
    expect(value.rows.map((x) => x[1])).toEqual([id]);
    await add(log, ending(id, request1));
    expect(await latestOf(log, 'house:1')).toEqual([]);
  });

  it('names the request among what a flat table was read from', async () => {
    const log = await sealed();
    const id = await add(log, reading(1));
    const before = await flatFrontier(log, { concept: 'reading@1' });
    await add(log, request([id]));
    const after = await flatFrontier(log, { concept: 'reading@1' });
    expect(after.value).toEqual(before.value);
    expect(after.cut.digest).not.toBe(before.cut.digest);
  });

  it('is what PrismQL says it is, whatever was written', async () => {
    let seed = 7;
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    let deleted = 0;
    for (let run = 0; run < 12; run++) {
      const log = await sealed();
      const ids: { id: string; entity: string }[] = [];
      const requests: string[] = [];
      const some = () => ids[below(ids.length)] as { id: string; entity: string };
      for (let step = 0; step < 40; step++) {
        const entity = `house:${below(3)}`;
        const own = ids.filter((x) => x.entity === entity);
        const what = ids.length < 3 ? 0 : below(8);
        if (what < 3) {
          const old = own.length > 0 && below(2) ? own[below(own.length)] : undefined;
          const refs = old ? [ref('supersedes', old.id)] : [];
          ids.push({ id: await add(log, reading(step, entity, refs)), entity });
        } else if (what < 5) {
          const asks = [['*'], [some().id], [some().id, '*'], []][below(4)] as string[];
          requests.push(await add(log, request(asks, entity)));
        } else if (what < 7 && requests.length > 0) {
          const old = some();
          const answers = requests[below(requests.length)] as string;
          await add(log, ending(old.id, answers, below(5) ? old.entity : entity));
        } else if (below(3) === 0)
          await close(log, below(2) ? some().id : (requests[0] ?? some().id));
      }
      const found = await read(db(log));
      if (found.kind !== 'response') throw new Error(JSON.stringify(found));
      const theirs = found.value.map((x: any) => x.id).sort();
      const ours = await Promise.all([0, 1, 2].map((n) => latestOf(log, `house:${n}`)));
      expect(ours.flat().sort(), `run ${run}`).toEqual(theirs);
      const { value } = await flatFrontier(log, { concept: 'reading@1', frontier: 'tips' });
      expect(value.rows.map((x) => x[1]).sort(), `run ${run}`).toEqual(theirs);
      deleted += ids.length - theirs.length;
    }
    expect(deleted).toBeGreaterThan(40);
  });
});
