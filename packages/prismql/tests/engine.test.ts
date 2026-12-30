import { GRANT, gen, grantRefs, mulberry32, PenLog, type Rec, type Tuple } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import {
  answerExtends,
  clientOf,
  memoryStore,
  tupleAccess,
  type CommitmentBody,
  type Outcome,
  type Store,
  type WriteOutcome,
} from '../src/index.ts';
import { engineOf, everyone } from './engine.test-util.ts';
import { readGen, recordGen } from './fixture.test-util.ts';

const all = (s: Store): Promise<Rec[]> => s.scan({});
const refusal = (o: Outcome | WriteOutcome<CommitmentBody>): string =>
  o.kind === 'refusal' ? o.code : o.kind;

function value(o: Outcome): any {
  if (o.kind !== 'response' && o.kind !== 'effect') throw new Error(JSON.stringify(o));
  return o.value;
}
function proposal(o: Outcome): CommitmentBody {
  if (o.kind !== 'deferral' || o.needs === 'records' || !o.proposal)
    throw new Error(JSON.stringify(o));
  return o.proposal;
}

describe('writes', () => {
  it('append, and change a record only by a later one', async () => {
    const store = memoryStore();
    const db = clientOf(engineOf(store), 'ana');
    const made = await db.person.create({ data: { entity: 'e:1', name: 'Asha' } });
    if (made.kind !== 'effect') throw new Error('refused');
    const id = made.record.id;
    const next = await db.person.update({ where: { id }, data: { name: 'Asha K' } });
    expect(value(next).name).toBe('Asha K');
    const asks = [value(next).id];
    const ask = { data: { entity: 'e:1', basis: 'legal', reason: 'an order', asks } } as const;
    const request = value(await db.deletionRequest.create(ask)).id;
    await db.person.delete({ where: { id: value(next).id }, request });
    expect((await all(store)).map((r) => r.refs.map((x) => x.role))).toEqual([
      [],
      ['supersedes'],
      ['asks'],
      ['retracts', 'answers'],
    ]);
    const rows = value(await db.person.findMany({ versions: 'all' }));
    expect(rows.map((r: any) => [r.name, r.replacedBy.length, r.endedBy.length])).toEqual([
      ['Asha', 1, 0],
      ['Asha K', 0, 1],
    ]);
  });

  it('delete a record only at a request about the same entity', async () => {
    const engine = engineOf();
    const db = clientOf(engine, 'ana');
    const add = async (entity: string) =>
      value(await db.person.create({ data: { entity, name: entity } })).id;
    const ask = async (entity: string) =>
      value(
        await db.deletionRequest.create({
          data: { entity, basis: 'legal', reason: 'an order', asks: 'everything' },
        }),
      ).id;
    const [one, two] = [await add('e:1'), await add('e:2')];
    const where = { id: one };
    const bare = await engine.run('ana', { op: 'delete', concept: 'person', args: { where } });
    expect(bare).toMatchObject({ reason: expect.stringContaining('names the deletionRequest') });
    for (const request of [await ask('e:2'), two, 'nothing'])
      expect(await db.person.delete({ where, request })).toMatchObject({ code: 'not-held' });
    expect((await db.person.delete({ where, request: await ask('e:1') })).kind).toBe('effect');
    const left = value(await db.person.findMany({ asHeld: true }));
    expect(left.map((r: any) => r.id)).toEqual([two]);
    const said = { entity: 'e:1', basis: 'mood', reason: 'x', asks: 'everything' };
    const bad = { op: 'create', concept: 'deletionRequest', args: { data: said } };
    expect(await engine.run('ana', bad)).toMatchObject({ code: 'bad-request' });
  });

  it('end nothing until the request is there, whichever came first', async () => {
    const from = memoryStore();
    const db = clientOf(engineOf(from), 'ana');
    const { id } = value(await db.person.create({ data: { entity: 'e:1', name: 'a' } }));
    const ask = {
      data: { entity: 'e:1', basis: 'legal', reason: 'an order', asks: [id] },
    } as const;
    const request = value(await db.deletionRequest.create(ask)).id;
    await db.person.delete({ where: { id }, request });
    const records = await all(from);
    const isAsk = (r: Rec) => r.id === request;
    const store = memoryStore();
    const there = clientOf(engineOf(store), 'ana');
    const live = async () => value(await there.person.findMany({ asHeld: true })).length;
    await store.append(records.filter((r) => !isAsk(r)));
    expect(await live()).toBe(1);
    expect(value(await there.person.findUnique({ where: { id } }))).toMatchObject({ endedBy: [] });
    await store.append(records.filter(isAsk));
    expect(await live()).toBe(0);
    expect(value(await there.person.findUnique({ where: { id } })).endedBy).toHaveLength(1);
  });

  it('two changes to one record both stay, until one settles both', async () => {
    const db = clientOf(engineOf(), 'ana');
    const { id } = value(await db.person.create({ data: { entity: 'e:1', name: 'a' } }));
    const b = value(await db.person.update({ where: { id }, data: { name: 'b' } })).id;
    const c = value(await db.person.update({ where: { id }, data: { name: 'c' } })).id;
    const names = async () =>
      value(await db.person.findMany({ asHeld: true })).map((r: any) => r.name);
    expect(await names()).toEqual(['b', 'c']);
    await db.person.update({ where: { id: b, alsoReplaces: [c] }, data: { name: 'd' } });
    expect(await names()).toEqual(['d']);
  });

  it('refuses what the schema does not allow, by name', async () => {
    const e = engineOf();
    const run = async (op: string, concept: string, args: unknown): Promise<string> => {
      const o = await e.run('ana', { op, concept, args });
      return o.kind === 'refusal' ? o.reason : o.kind;
    };
    expect(await run('deleteMany', 'person', {})).toMatch(/changing set/);
    for (const op of ['updateMany', 'upsert'])
      expect(await run(op, 'reading', {})).toMatch(/not versioned/);
    expect(await run('update', 'reading', { where: { id: 'x' }, data: { value: 1 } })).toMatch(
      /not replaced/,
    );
    expect(await run('delete', 'stock', { where: { id: 'x' } })).toMatch(/not ended/);
    expect(
      await run('create', 'reading', { data: { entity: 'e', value: -1, place: 'home' } }),
    ).toMatch(/below 0/);
    expect(await run('create', 'reading', { data: { entity: 'e', value: 1 } })).toMatch(
      /place is missing/,
    );
    expect(await run('findMany', 'constructor', {})).toMatch(/no concept/);
    expect(await run('findMany', 'reading', { where: { toString: 'x' } })).toMatch(
      /no field or relation/,
    );
    expect(await run('findMany', 'reading', { where: { value: { $gt: 1 } } })).toMatch(/not known/);
    let deep: object = { value: 1 };
    for (let i = 0; i < 10; i++) deep = { NOT: deep };
    expect(await run('findMany', 'reading', { where: deep })).toMatch(/deeper than/);
  });
});

describe('access runs first', () => {
  const grant = (t: Tuple, stamp: number, id: string, retracts?: string): Rec => ({
    id,
    concept: GRANT,
    author: 'root',
    stamp,
    entity: t.object,
    refs: retracts ? [{ role: 'retracts', target: retracts }] : grantRefs(t),
    body: t,
  });

  it('a read computes nothing over records its key may not read', async () => {
    const store = memoryStore();
    const tuple = (object: string, relation: string, key: string): Tuple => ({
      object,
      relation,
      subject: { key },
    });
    let grants = PenLog.of<unknown>([
      grant(tuple('e:1', 'write', 'ana'), 1, 'g1'),
      grant(tuple('e:2', 'write', 'ana'), 1, 'g2'),
      grant(tuple('e:1', 'read', 'bina'), 1, 'g3'),
    ]);
    const e = engineOf(
      store,
      tupleAccess(() => grants, {}),
    );
    const ana = clientOf(e, 'ana');
    const bina = clientOf(e, 'bina');
    for (const entity of ['e:1', 'e:2'])
      await ana.reading.create({ data: { entity, value: 2, place: 'home' } });

    expect(
      refusal(await bina.reading.create({ data: { entity: 'e:1', value: 1, place: 'home' } })),
    ).toBe('not-allowed');
    expect(value(await bina.reading.findMany()).map((r: any) => r.entity)).toEqual(['e:1']);
    expect(value(await bina.reading.aggregate({ _count: true, _sum: { value: true } }))).toEqual({
      _count: { atLeast: 1 },
      _sum: { value: { atLeast: 2 } },
    });
    // Ana writes and may not read, so it reads nothing back.
    expect(value(await ana.reading.findMany())).toEqual([]);
    // Naming an old time does not bring back an access that has ended.
    grants = grants.append(grant(tuple('e:1', 'read', 'bina'), 5, 'g4', 'g3'));
    expect(value(await bina.reading.findMany({ asOf: 2 }))).toEqual([]);
  });

  it('a read that waits for a close says nothing of records its key may not read', async () => {
    const access = {
      may: (key: string, _: string, entity: string) => key === 'ana' || entity === 'e:1',
    };
    const e = engineOf(memoryStore(), access);
    const [ana, bina] = [clientOf(e, 'ana'), clientOf(e, 'bina')];
    const add = (entity: string) =>
      ana.reading.create({ data: { entity, value: 2, place: 'home' } });
    const average = { _avg: { value: true } } as const;
    await add('e:1');
    const before = await bina.reading.aggregate(average);
    const seen = await ana.reading.aggregate(average);
    await add('e:2');
    expect(await bina.reading.aggregate(average)).toMatchObject({
      awaits: (before as { awaits: string }).awaits,
      proposal: null,
    });
    expect(await ana.reading.aggregate(average)).not.toEqual(seen);
  });

  it('a settled read is refused when its cut holds a record the key may not read', async () => {
    const store = memoryStore();
    const e = engineOf(store);
    const ana = clientOf(e, 'ana');
    for (const entity of ['e:1', 'e:2']) await ana.person.create({ data: { entity, name: 'x' } });
    const body = proposal(await ana.person.findMany());
    const c = await e.commit('ana', body);
    await e.attest('bina', (c as { record: Rec }).record.id);
    const under = (body as { name: string }).name;
    expect(value(await ana.person.findMany({ under }))).toHaveLength(2);
    const half = engineOf(store, { may: (_k, _a, entity) => entity === 'e:1' });
    expect(refusal(await clientOf(half, 'dev').person.findMany({ under }))).toBe('not-allowed');
    const narrow = await clientOf(half, 'dev').person.findMany({ under, where: { entity: 'e:1' } });
    expect(value(narrow)).toHaveLength(1);
    // And it is given no proposal, which would list the ids.
    expect(await clientOf(half, 'dev').person.findMany()).toMatchObject({
      kind: 'deferral',
      proposal: null,
    });
  });
});

describe('commitments', () => {
  it('close: one signer is not enough, and a later record changes nothing', async () => {
    const e = engineOf();
    const ana = clientOf(e, 'ana');
    await ana.reading.create({ data: { entity: 'e:1', value: 4, place: 'home' } });
    await ana.reading.create({ data: { entity: 'e:1', value: 2, place: 'home' } });
    const ask = { _avg: { value: true }, under: 'day 1' } as const;
    const body = proposal(await ana.reading.aggregate(ask));
    const c = (await e.commit('ana', body)) as { record: Rec };
    expect((await ana.reading.aggregate(ask)).kind).toBe('deferral');
    await e.attest('bina', c.record.id);
    const settled = await ana.reading.aggregate(ask);
    expect(settled).toMatchObject({
      standing: 'settled',
      value: { _avg: { value: 3 } },
      under: { commitment: c.record.id },
    });
    await ana.reading.create({ data: { entity: 'e:1', value: 99, place: 'home' } });
    expect(await ana.reading.aggregate(ask)).toEqual(settled);
    expect(refusal(await ana.person.findMany({ under: 'day 1' }))).toBe('outside-close');
    // Exact under the close, a bound without it.
    expect(value(await ana.reading.aggregate({ _count: true, under: 'day 1' }))._count).toBe(2);
    expect(value(await ana.reading.aggregate({ _count: true }))._count).toEqual({ atLeast: 3 });
  });

  it('choose: one claim holds the value, and no signer picks twice', async () => {
    const e = engineOf();
    const ana = clientOf(e, 'ana');
    const ask = { where: { slot: '9:00' } } as const;
    const first = await ana.booking.create({ data: { entity: 'b:1', slot: '9:00' } });
    const second = await clientOf(e, 'bina').booking.create({
      data: { entity: 'b:2', slot: '9:00' },
    });
    expect((first as { awaits: readonly string[] }).awaits).toEqual([
      'choose:["booking","slot","9:00"]',
    ]);
    const body = proposal(await ana.booking.findUnique(ask));
    expect(body).toMatchObject({ kind: 'choose', winner: value(first).id });
    await e.commit('ana', body);
    const other = { ...body, winner: value(second).id } as CommitmentBody;
    expect(refusal(await e.commit('ana', other))).toBe('already-attested');
    expect(refusal(await e.commit('dev', body))).toBe('not-a-signer');
    await e.commit('chandra', other);
    expect((await ana.booking.findUnique(ask)).kind).toBe('deferral');
    // The third signer decides, and signing the same choice as its own record counts too.
    await e.commit('bina', other);
    expect(value(await ana.booking.findUnique(ask)).entity).toBe('b:2');
    expect(
      value(await ana.booking.findUnique({ where: { slot: '10:00' }, asHeld: true })),
    ).toBeNull();
  });

  it('order: an entry that would break the bound is passed over, the same everywhere', async () => {
    const e = engineOf();
    const ana = clientOf(e, 'ana');
    const add = async (change: number) =>
      value(await ana.stock.create({ data: { entity: 's:1', change } })).id as string;
    const ask = { where: { entity: 's:1' }, _sum: { change: true } } as const;
    const settle = async () => {
      const body = proposal(await ana.stock.aggregate(ask));
      await e.commit('ana', body);
      await e.commit('bina', body);
      return body;
    };
    await add(5);
    const a = await add(-4);
    const b = await add(-3);
    const body = await settle();
    expect(value(await ana.stock.aggregate(ask))).toEqual({ _sum: { change: 1 }, passedOver: [b] });
    // A longer order extends it; one that reorders it is refused.
    const c = await add(2);
    const longer = {
      ...body,
      cut: [...(body as { cut: readonly string[] }).cut, c],
    } as CommitmentBody;
    await e.commit('chandra', longer);
    expect(value(await ana.stock.aggregate(ask))._sum.change).toBe(1);
    await e.commit('ana', longer);
    expect(value(await ana.stock.aggregate(ask))._sum.change).toBe(3);
    const swapped = { ...body, cut: [b, a] } as CommitmentBody;
    expect(refusal(await e.commit('ana', swapped))).toBe('already-attested');
  });

  it('two that both count are reported, never picked between', async () => {
    const e = engineOf();
    const one: Omit<Rec, 'id'>[] = ['x', 'y'].map((name, i) => ({
      concept: 'person@1',
      author: 'ana',
      stamp: i,
      entity: `e:${name}`,
      refs: [],
      body: { name },
    }));
    const people = one.map((r) => ({ id: e.idOf(r), ...r }));
    await e.admit(people);
    const forged = people.flatMap((p, i) => {
      const body = { kind: 'close', name: 'n', concepts: ['person'], entities: null, cut: [p.id] };
      const c = {
        concept: 'commitment@1',
        author: 'ana',
        stamp: 9,
        entity: 'close:n',
        refs: [],
        body,
      };
      const id = e.idOf(c);
      return [
        { id, ...c },
        ...['ana', 'bina'].map((author) => {
          const x = {
            concept: 'attest@1',
            author,
            stamp: 10 + i,
            entity: 'close:n',
            refs: [{ role: 'cosigns', target: id }],
            body: null,
          };
          return { id: e.idOf(x), ...x };
        }),
      ];
    });
    expect((await e.admit(forged)).refused).toEqual([]);
    expect(refusal(await clientOf(e, 'ana').person.findMany({ under: 'n' }))).toBe(
      'conflicting-commitments',
    );
  });

  it('with no seal, a read that needs one is refused, and says what to ask instead', async () => {
    const db = clientOf(engineOf(), 'ana');
    await db.draft.create({ data: { entity: 'd', text: 'x' } });
    expect(refusal(await db.draft.findMany())).toBe('no-seal-rule');
    expect(await db.draft.findMany({ asHeld: true })).toMatchObject({
      standing: 'as-held',
      cut: { size: 1 },
    });
    expect(await db.draft.findMany({ versions: 'all' })).toMatchObject({ standing: 'settled' });
  });
});

describe('replicas', () => {
  /** A stream as a network gives it: any order, repeats, batches. */
  async function deliver(r: () => number, records: readonly Rec[], store: Store): Promise<void> {
    for (const x of gen.deliveries(records)(r)) await store.append([x]);
  }

  it('any order of arrival gives one answer, and every settled answer is only extended', async () => {
    const r = mulberry32(3);
    for (let run = 0; run < 150; run++) {
      const records = [
        ...new Map(
          gen
            .array(
              recordGen,
              9,
            )(r)
            .map((x) => [x.id, x]),
        ).values(),
      ];
      const [a, b] = [memoryStore(), memoryStore()];
      await deliver(r, records.slice(0, 5), a);
      const [left, right] = [engineOf(a), engineOf(b)];
      const requests = Array.from({ length: 6 }, () => readGen(r));
      const early = await Promise.all(requests.map((q) => left.run('ana', q)));
      await deliver(r, records, a);
      await deliver(r, records, b);
      for (const [i, q] of requests.entries()) {
        const late = await left.run('ana', q);
        expect(await right.run('ana', q)).toEqual(late);
        const first = early[i] as Outcome;
        if (first.kind !== 'response') continue;
        expect(first.standing).toBe('settled');
        expect(answerExtends(first.value, value(late))).toBe(true);
      }
    }
  });

  it('a sealed answer is one answer on every replica that holds the cut', async () => {
    const r = mulberry32(8);
    let sealed = 0;
    for (let run = 0; run < 150; run++) {
      const records = [
        ...new Map(
          gen
            .array(
              recordGen,
              9,
            )(r)
            .map((x) => [x.id, x]),
        ).values(),
      ];
      const [a, b] = [memoryStore(), memoryStore()];
      const [left, right] = [engineOf(a), engineOf(b)];
      await a.append(records.slice(0, 5));
      const drawn = readGen(r) as { args: object };
      const q = { ...drawn, args: { ...drawn.args, under: 'n' } };
      const first = await left.run('ana', q);
      if (first.kind !== 'deferral') throw new Error(JSON.stringify(first));
      await left.commit('ana', proposal(first));
      await left.commit('bina', proposal(first));
      const answer = await left.run('ana', q);
      const paper = (await all(a)).filter((x) => /^(commitment|attest)@/.test(x.concept));
      await b.append(paper);
      const lacking = await right.run('ana', q);
      if (records.length > 0 && lacking.kind === 'deferral') expect(lacking.needs).toBe('records');
      await deliver(r, records, b);
      await a.append(records);
      expect(await right.run('ana', q)).toEqual(answer);
      expect(await left.run('ana', q)).toEqual(answer);
      sealed++;
    }
    expect(sealed).toBe(150);
  });

  it('admits a record only as a local write would have made it', async () => {
    const from = memoryStore();
    const source = engineOf(from);
    const ana = clientOf(source, 'ana');
    const { id } = value(await ana.person.create({ data: { entity: 'e:1', name: 'a' } }));
    await ana.reading.create({
      data: { entity: 'e:1', value: 1, place: 'home', person: { connect: { id } } },
    });
    await ana.person.update({ where: { id }, data: { name: 'b' } });
    const ask = {
      data: { entity: 'e:1', basis: 'administrative', reason: 'a duplicate', asks: [id] },
    } as const;
    const request = value(await ana.deletionRequest.create(ask)).id;
    await ana.person.delete({ where: { id }, request });
    const records = await all(from);
    const to = engineOf();
    expect(await to.admit(records)).toEqual({ admitted: records.map((r) => r.id), refused: [] });

    const good = records[0] as Rec;
    const remade = (change: object): Rec => {
      const { id: _id, ...rest } = { ...good, ...change };
      return { id: to.idOf(rest), ...rest };
    };
    const bad: [unknown, RegExp][] = [
      [{ ...good, body: { name: 'z' } }, /id is not its content/],
      [remade({ body: { name: 1 } }), /not a string/],
      [remade({ concept: 'other@1' }), /undeclared concept/],
      [remade({ refs: [{ role: 'admin', target: 'x' }] }), /not one of/],
      [remade({ concept: 'reading@1', refs: [{ role: 'supersedes', target: 'x' }] }), /not one of/],
      [remade({ concept: 'commitment@1', body: { kind: 'close' } }), /close/],
      [null, /no record/],
      [{ ...good, stamp: 'now' }, /no record/],
    ];
    for (const [r, why] of bad) {
      const { admitted, refused } = await to.admit([r as Rec]);
      expect(admitted).toEqual([]);
      expect(refused[0]?.reason).toMatch(why);
    }
    const stranger = engineOf(memoryStore(), { may: (key) => key !== 'ana' });
    expect((await stranger.admit([good])).refused[0]?.reason).toMatch(/may not write/);
    expect(everyone.may('x', 'read', 'y')).toBe(true);
  });
});
