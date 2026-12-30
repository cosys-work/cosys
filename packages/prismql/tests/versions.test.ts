import { categorical, gen, mulberry32, versioned, type Rec } from '@cosys/meta';
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  clientOf,
  defineSchema,
  deletionRequest,
  Engine,
  httpHandler,
  memoryStore,
  syntaxOf,
  type Access,
  type Store,
} from '../src/index.ts';
import { hash } from './fixture.test-util.ts';

const about = { version: 1, metatype: 'organisational' } as const;
const seal = { kind: 'quorum', parties: ['ana', 'bina', 'chandra'], need: 2 } as const;
const schema = defineSchema({
  plan: {
    concept: { ...about, name: 'plan', archetype: versioned(categorical), roles: ['person'] },
    fields: { goal: { type: 'string' }, step: { type: 'number', min: 0, optional: true } },
    relations: { person: { kind: 'one', concept: 'person', role: 'person' } },
    delete: 'deletionRequest',
    seal,
  },
  person: {
    concept: { ...about, name: 'person', archetype: 'categorical' },
    fields: { name: { type: 'string' } },
  },
  slot: {
    concept: { ...about, name: 'slot', archetype: versioned('categorical') },
    fields: { at: { type: 'string' } },
    unique: ['at'],
    seal,
  },
  deletionRequest: { ...deletionRequest, seal },
});
const anyone: Access = { may: () => true };

function device(store: Store = memoryStore(), access = anyone, clock = { t: 0 }, of = schema) {
  const engine = new Engine({
    ...{ schema: of, store, access, hash, now: () => ++clock.t },
    authentic: () => true,
  });
  return { engine, store, clock, ana: clientOf(engine, 'ana'), bina: clientOf(engine, 'bina') };
}
type Device = ReturnType<typeof device>;

/** What was written, or a failed test. */
const done = <T extends { kind: string }>(x: T): Exclude<T, { kind: 'refusal' }> => {
  if (x.kind === 'refusal') throw new Error(JSON.stringify(x));
  return x as never;
};
const code = (x: { kind: string; code?: string }): string | undefined => x.code;
const held = (d: Device): Promise<Rec[]> => d.store.scan({ concepts: ['plan@1'] });
const goals = async (d: Device, entity?: string): Promise<string[]> => {
  const o = await d.ana.plan.findMany({ asHeld: true, ...(entity && { where: { entity } }) });
  if (o.kind !== 'response') throw new Error('no answer');
  return o.value.map((x) => x.goal).sort();
};
const start = async (d: Device, entity: string, goal: string): Promise<string> =>
  done(await d.ana.plan.create({ data: { entity, goal } })).value.id;

/** A plan written elsewhere, its id its content's. */
const elsewhere = (d: Device, x: Pick<Rec, 'entity' | 'stamp' | 'refs' | 'body'>): Rec => {
  const r = { concept: 'plan@1', author: 'ana', ...x };
  return { id: d.engine.idOf(r), ...r };
};

describe('updateMany', () => {
  it('adds a new version of each current one that matches', async () => {
    const d = device();
    const a = await start(d, 'p:1', 'walk');
    const b = await start(d, 'p:2', 'walk');
    await start(d, 'p:3', 'swim');
    const o = done(
      await d.ana.plan.updateMany({
        where: { goal: 'walk' },
        data: { goal: 'run', step: 1 },
        asHeld: true,
      }),
    );
    expect(o.standing).toBe('as-held');
    expect(o.value.map((x) => x.replaces).sort()).toEqual([a, b].sort());
    expect(o.records.map((r) => r.id)).toEqual(o.value.map((x) => x.id));
    expect(o.cut.size).toBe(3);
    expect(o).not.toHaveProperty('unwritten');
    expect(await goals(d)).toEqual(['run', 'run', 'swim']);
    // The past values stay.
    expect(await held(d)).toHaveLength(5);
    const none = done(
      await d.ana.plan.updateMany({ where: { goal: 'fly' }, data: { step: 2 }, asHeld: true }),
    );
    expect([none.records, none.value]).toEqual([[], []]);
  });

  it('leaves a fork a fork, and keeps what it was not asked to change', async () => {
    const d = device();
    const id = await start(d, 'p:1', 'walk');
    const person = done(await d.ana.person.create({ data: { entity: 'p:1', name: 'Asha' } }));
    for (const [goal, step] of [
      ['run', 1],
      ['swim', 2],
    ] as const)
      await d.ana.plan.update({
        where: { id },
        data: { goal, step, person: { connect: { id: person.value.id } } },
      });
    const o = done(await d.ana.plan.updateMany({ data: { step: 9 }, asHeld: true }));
    expect(o.value).toHaveLength(2);
    for (const r of o.records) {
      expect(r.refs.filter((x) => x.role === 'supersedes')).toHaveLength(1);
      expect(r.refs).toContainEqual({ role: 'person', target: person.value.id });
    }
    expect(await goals(d)).toEqual(['run', 'swim']);
  });

  it('writes nothing when one would be refused', async () => {
    const store = memoryStore();
    const d = device(store);
    for (const n of [1, 2, 3]) await start(d, `p:${n}`, 'walk');
    const before = (await held(d)).length;
    const all = { data: { step: 1 }, asHeld: true } as const;

    const limited = device(store, {
      may: (_k, ability, entity) => ability === 'read' || entity !== 'p:3',
    });
    const no = await limited.ana.plan.updateMany(all);
    expect(no).toMatchObject({ kind: 'refusal', code: 'not-allowed' });
    expect(await held(d)).toHaveLength(before);

    // A version that another schema let in, and this one does not.
    const narrow = defineSchema({
      ...schema,
      plan: {
        ...schema.plan,
        fields: { goal: { type: 'string', oneOf: ['walk'] }, step: { type: 'number' } },
      },
    });
    const strict = device(store, anyone, { t: 100 }, narrow as never);
    expect(code(await strict.ana.plan.updateMany(all))).toBeUndefined();
    await start(d, 'p:4', 'fly');
    const then = (await held(d)).length;
    expect(await strict.ana.plan.updateMany(all)).toMatchObject({
      code: 'bad-request',
      reason: expect.stringMatching(/new version of .*goal/) as string,
    });
    expect(await held(d)).toHaveLength(then);
  });

  it('passes over what the key may not read, and does not tell of it', async () => {
    const store = memoryStore();
    const d = device(store);
    await start(d, 'p:1', 'walk');
    await start(d, 'p:2', 'walk');
    const one = device(store, { may: (_k, _a, entity) => entity === 'p:1' });
    const o = done(await one.ana.plan.updateMany({ data: { goal: 'run' }, asHeld: true }));
    expect(o.records.map((r) => r.entity)).toEqual(['p:1']);
    expect(o.cut.size).toBe(1);
  });

  it('says what was written when the store fails midway', async () => {
    const inner = memoryStore();
    let breaks: number | null = null;
    const d = device({
      ...inner,
      append: async (records) => {
        if (breaks === null) return inner.append(records);
        await inner.append(records.slice(0, breaks));
        throw new Error('the disk is full');
      },
    });
    const ids = [];
    for (const n of [1, 2, 3]) ids.push(await start(d, `p:${n}`, 'walk'));
    breaks = 2;
    const all = { data: { goal: 'run' }, asHeld: true } as const;
    const o = done(await d.ana.plan.updateMany(all));
    expect(o.records).toHaveLength(2);
    expect(o.value).toHaveLength(2);
    expect([...o.value.map((x) => x.replaces), ...(o.unwritten ?? [])].sort()).toEqual(ids.sort());
    expect(await goals(d)).toEqual(['run', 'run', 'walk']);
    breaks = 0;
    await expect(d.ana.plan.updateMany(all)).rejects.toThrow('the disk is full');
  });

  it('has to be told that it acts on what is held', async () => {
    const d = device();
    for (const asHeld of [undefined, false])
      expect(
        await d.engine.run('ana', {
          ...{ op: 'updateMany', concept: 'plan' },
          args: { data: { goal: 'x' }, ...(asHeld !== undefined && { asHeld }) },
        }),
      ).toMatchObject({ code: 'bad-request', reason: expect.stringMatching(/asHeld/) as string });
  });
});

describe('upsert', () => {
  const say = (goal: string) => ({
    where: { entity: 'p:1' },
    create: { goal, step: 0 },
    update: { goal },
  });

  it('makes the first version, then new ones', async () => {
    const d = device();
    const first = done(await d.ana.plan.upsert(say('walk')));
    expect(first).toMatchObject({ did: 'create', standing: 'as-held', value: { step: 0 } });
    const next = done(await d.ana.plan.upsert(say('run')));
    expect(next).toMatchObject({ did: 'update', value: { goal: 'run', step: 0 } });
    expect(next.record.refs).toEqual([{ role: 'supersedes', target: first.record.id }]);
    expect(await goals(d)).toEqual(['run']);
  });

  it('refuses a fork by naming the versions, until one update replaces both', async () => {
    const [one, two] = [device(), device()];
    const a = done(await one.ana.plan.upsert(say('walk')));
    const b = done(await two.ana.plan.upsert({ ...say('run'), create: { goal: 'run' } }));
    expect([a.did, b.did]).toEqual(['create', 'create']);
    await one.engine.admit(await held(two));
    await two.engine.admit(await held(one));
    for (const d of [one, two]) {
      expect(await goals(d)).toEqual(['run', 'walk']);
      const no = await d.ana.plan.upsert(say('swim'));
      expect(no).toMatchObject({ kind: 'refusal', code: 'forked' });
      for (const x of [a, b]) expect((no as { reason: string }).reason).toContain(x.record.id);
      expect(await held(d)).toHaveLength(2);
    }
    await one.ana.plan.update({
      where: { id: a.record.id, alsoReplaces: [b.record.id] },
      data: { goal: 'swim' },
    });
    await two.engine.admit(await held(one));
    expect(done(await two.ana.plan.upsert(say('row'))).did).toBe('update');
    expect(await goals(two)).toEqual(['row']);
  });

  it('does not bring back what was deleted, whichever of the two comes first', async () => {
    const d = device();
    const id = await start(d, 'p:1', 'walk');
    const request = done(
      await d.ana.deletionRequest.create({
        data: { entity: 'p:1', basis: 'legal', reason: 'an order', asks: [id] },
      }),
    ).value.id;
    done(await d.ana.plan.delete({ where: { id }, request }));
    const count = (await held(d)).length;
    expect(code(await d.ana.plan.upsert(say('run')))).toBe('deleted');
    expect(await held(d)).toHaveLength(count);

    const late = device();
    const all = await d.store.scan({});
    await late.engine.admit(all.filter((r) => r.id !== id));
    expect(code(await late.ana.plan.upsert(say('run')))).toBe('deleted');
    // One that says so may start again, and then there is a version to update.
    done(await d.ana.plan.create({ data: { entity: 'p:1', goal: 'swim' } }));
    expect(done(await d.ana.plan.upsert(say('row'))).did).toBe('update');
  });

  it('judges the key and both bodies before it writes', async () => {
    const store = memoryStore();
    const blind = device(store, { may: (_k, ability) => ability === 'write' });
    const reader = device(store, { may: (_k, ability) => ability === 'read' });
    for (const d of [blind, reader])
      expect(code(await d.ana.plan.upsert(say('walk')))).toBe('not-allowed');
    const d = device(store);
    await start(d, 'p:1', 'walk');
    const run = (args: object): ReturnType<typeof d.engine.run> =>
      d.engine.run('ana', { op: 'upsert', concept: 'plan', args: { ...say('run'), ...args } });
    for (const args of [
      { create: {} },
      { create: { goal: 'x', entity: 'p:2' } },
      { update: {} },
      { update: { step: -1 } },
      { where: { id: 'x' } },
      { where: { entity: '' } },
    ])
      expect(await run(args)).toMatchObject({ code: 'bad-request' });
    expect(await held(d)).toHaveLength(1);
  });

  it('is not there for a concept with a unique field', async () => {
    const d = device();
    expect(d.ana.slot).not.toHaveProperty('upsert');
    expect(d.ana.slot).toHaveProperty('updateMany');
    expect(
      await d.engine.run('ana', {
        ...{ op: 'upsert', concept: 'slot' },
        args: { where: { entity: 'p:1' }, create: { at: '9' }, update: { at: '9' } },
      }),
    ).toMatchObject({ code: 'bad-request', reason: expect.stringMatching(/unique/) as string });
  });
});

/** The current versions, kept as a plain list: everything seen less everything superseded or ended. */
class Plain {
  readonly versions = new Map<string, { entity: string; goal: string; step?: number }>();
  readonly gone = new Set<string>();
  readonly ended = new Set<string>();
  current(where: (v: { entity: string; goal: string }) => boolean = () => true): string[] {
    return [...this.versions]
      .filter(([id, v]) => !this.gone.has(id) && !this.ended.has(id) && where(v))
      .map(([id]) => id);
  }
  next(id: string, old: readonly string[], change: { goal?: string; step?: number }): void {
    const base = this.versions.get(old[0] as string) as { entity: string; goal: string };
    this.versions.set(id, { ...base, ...change });
    for (const x of old) this.gone.add(x);
  }
}

it('agrees with a plain list over random histories', async () => {
  const did = { many: 0, forked: 0, deleted: 0, create: 0, update: 0, late: 0 };
  for (let seed = 1; seed <= 150; seed++) {
    const r = mulberry32(seed);
    const pick = <T>(xs: readonly T[]): T => gen.pick(xs)(r);
    const d = device();
    const plain = new Plain();
    const wait: { r: Rec; old: string }[] = [];
    for (let n = 0; n < 25; n++) {
      const [entity, goal] = [pick(['p:1', 'p:2', 'p:3']), pick(['walk', 'run', 'swim'])];
      const ids = [...plain.versions.keys()];
      const what = r();
      const before = (await held(d)).length;
      if (what < 0.12) {
        plain.versions.set(await start(d, entity, goal), { entity, goal });
      } else if (what < 0.3 && ids.length > 0) {
        const id = pick(ids);
        const o = done(await d.ana.plan.update({ where: { id }, data: { goal } }));
        plain.next(o.value.id, [id], { goal });
      } else if (what < 0.38 && ids.length > 0) {
        // One made elsewhere whose parent comes later, or never.
        const old = elsewhere(d, { entity, stamp: 1000 * seed + n, refs: [], body: { goal } });
        const refs = [{ role: 'supersedes', target: old.id }];
        const child = elsewhere(d, { entity, stamp: old.stamp + 1, refs, body: { goal: 'run' } });
        await d.engine.admit([child]);
        plain.versions.set(child.id, { entity, goal: 'run' });
        plain.gone.add(old.id);
        wait.push({ r: old, old: child.id });
      } else if (what < 0.46 && wait.length > 0) {
        const { r: old } = wait.pop() as { r: Rec };
        await d.engine.admit([old]);
        plain.versions.set(old.id, {
          entity: old.entity,
          goal: (old.body as { goal: string }).goal,
        });
        did.late++;
      } else if (what < 0.55 && ids.length > 0) {
        const id = pick(ids);
        const { entity: whose } = plain.versions.get(id) as { entity: string };
        const data = { entity: whose, basis: 'legal', reason: 'x', asks: [id] } as const;
        const request = done(await d.ana.deletionRequest.create({ data })).value.id;
        done(await d.ana.plan.delete({ where: { id }, request }));
        plain.ended.add(id);
      } else if (what < 0.78) {
        const [where, match] = pick([
          [{ goal }, (v: { goal: string }) => v.goal === goal],
          [{ entity }, (v: { entity: string }) => v.entity === entity],
          [{ NOT: { goal } }, (v: { goal: string }) => v.goal !== goal],
          [{}, () => true],
        ] as [object, (v: { entity: string; goal: string }) => boolean][]);
        const want = plain.current(match);
        const change = { goal: pick(['walk', 'run']), step: n };
        const o = done(await d.ana.plan.updateMany({ where, data: change, asHeld: true }));
        expect(o.value.map((x) => x.replaces).sort()).toEqual(want.sort());
        expect((await held(d)).length).toBe(before + want.length);
        for (const { id, replaces } of o.value) plain.next(id, [replaces], change);
        did.many += want.length;
      } else {
        const mine = plain.current((v) => v.entity === entity);
        const any = [...plain.versions.values()].some((v) => v.entity === entity);
        const o = await d.ana.plan.upsert({
          where: { entity },
          create: { goal },
          update: { goal },
        });
        if (mine.length > 1) expect(code(o)).toBe('forked');
        else if (mine.length === 0 && any) expect(code(o)).toBe('deleted');
        else {
          const made = done(o);
          expect(made.did).toBe(mine.length === 1 ? 'update' : 'create');
          if (mine.length === 1) plain.next(made.record.id, mine, { goal });
          else plain.versions.set(made.record.id, { entity, goal });
        }
        if (o.kind === 'refusal') expect(await held(d)).toHaveLength(before);
        did[o.kind === 'refusal' ? (o.code as 'forked' | 'deleted') : o.did]++;
      }
      const o = await d.ana.plan.findMany({ asHeld: true });
      if (o.kind !== 'response') throw new Error('no answer');
      const now = plain.current().sort();
      expect(o.value.map((x) => x.id).sort()).toEqual(now);
      for (const { id, goal: g } of o.value) expect(g).toBe(plain.versions.get(id)?.goal);
    }
  }
  for (const n of Object.values(did)) expect(n).toBeGreaterThan(30);
}, 60_000);

describe('in the other syntaxes', () => {
  it('Prisma has both by name', async () => {
    const d = device();
    const say = syntaxOf(d.engine, 'ana');
    const made = await say.prisma({
      plan: {
        upsert: { where: { entity: 'p:1' }, create: { goal: 'walk' }, update: { goal: 'run' } },
      },
    });
    expect(made).toMatchObject({ kind: 'effect', did: 'create' });
    if (made.kind === 'effect') expectTypeOf(made.value.goal).toEqualTypeOf<string>();
    const many = await say.prisma({
      plan: { updateMany: { where: { step: null }, data: { step: 3 }, asHeld: true } },
    });
    expect(many).toMatchObject({ kind: 'effects', value: [{}] });
    const beside = await say.prisma(
      { plan: { updateMany: { data: { step: 4 } } } },
      { asHeld: true },
    );
    if (beside.kind === 'effects')
      expectTypeOf(beside.value[0]!).toEqualTypeOf<{
        readonly id: string;
        readonly replaces: string;
      }>();
    expect(beside).toMatchObject({ kind: 'effects', value: [{}] });
  });

  it('Drizzle has them as an update by a filter, and an insert that meets a conflict', async () => {
    const d = device();
    const say = syntaxOf(d.engine, 'ana');
    const insert = {
      values: { entity: 'p:1', goal: 'walk' },
      onConflictDoUpdate: { target: 'entity', set: { goal: 'run' } },
    } as const;
    const first = await say.drizzle({ plan: { insert } });
    expect(first).toMatchObject({ kind: 'effect', did: 'create' });
    const second = await say.drizzle({ plan: { insert } });
    if (second.kind !== 'effect') throw new Error('refused');
    expectTypeOf(second.did).toEqualTypeOf<'create' | 'update'>();
    expect(second.did).toBe('update');

    const byFilter = await say.drizzle(
      { plan: { update: { set: { step: 1 }, where: { goal: { like: 'r%' } } } } },
      { asHeld: true },
    );
    if (byFilter.kind !== 'effects') throw new Error('refused');
    expect(byFilter.value).toMatchObject([{ replaces: second.record.id }]);
    const { id } = byFilter.value[0]!;
    const byId = await say.drizzle({ plan: { update: { set: { step: 2 }, where: { id } } } });
    if (byId.kind !== 'effect') throw new Error('refused');
    expectTypeOf(byId.value.goal).toEqualTypeOf<string>();
    expect(byId.record.refs).toEqual([{ role: 'supersedes', target: id }]);

    const wide = say.drizzle({ plan: { update: { set: { step: 1 }, where: { goal: 'run' } } } });
    expect(code(await wide)).toBe('bad-request');
    // @ts-expect-error an update says which
    expect(code(await say.drizzle({ plan: { update: { set: { step: 1 } } } }))).toBe('bad-request');
    const other = say.drizzle({
      // @ts-expect-error only the entity
      plan: { insert: { ...insert, onConflictDoUpdate: { target: 'goal', set: { goal: 'x' } } } },
    });
    expect(code(await other)).toBe('bad-request');
  });

  it('HTTP tells by its status what happened', async () => {
    const d = device();
    const serve = httpHandler(d.engine, { keyOf: () => 'ana' });
    const post = (op: string, args: object): Promise<number> =>
      serve(
        new Request(`https://clinic.example/plan/${op}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(args),
        }),
      ).then((x) => x.status);
    const upsert = { where: { entity: 'p:1' }, create: { goal: 'walk' }, update: { goal: 'run' } };
    expect(await post('updateMany', { data: { step: 1 }, asHeld: true })).toBe(200);
    expect(await post('upsert', upsert)).toBe(201);
    expect(await post('updateMany', { data: { step: 1 }, asHeld: true })).toBe(201);
    await start(d, 'p:1', 'swim');
    expect(await post('upsert', upsert)).toBe(409);
  });
});

it('the types follow the archetype', () => {
  const { ana, engine } = device();
  const say = syntaxOf(engine, 'ana');
  void (() => {
    // @ts-expect-error a person has no versions
    void ana.person.updateMany({ data: { name: 'x' }, asHeld: true });
    // @ts-expect-error a person has no versions
    void ana.person.upsert({ where: { entity: 'x' }, create: { name: 'x' }, update: {} });
    // @ts-expect-error a person has no versions
    void ana.person.latest();
    // @ts-expect-error a slot is unique
    void ana.slot.upsert({ where: { entity: 'x' }, create: { at: 'x' }, update: { at: 'x' } });
    // @ts-expect-error it says that it acts on what is held
    void ana.plan.updateMany({ data: { goal: 'x' } });
    // @ts-expect-error there is no such field
    void ana.plan.updateMany({ data: { aim: 'x' }, asHeld: true });
    // @ts-expect-error a first version has a goal
    void ana.plan.upsert({ where: { entity: 'x' }, create: {}, update: { goal: 'x' } });
    // @ts-expect-error by its entity alone
    void ana.plan.upsert({ where: { id: 'x' }, create: { goal: 'x' }, update: { goal: 'x' } });
    void say.prisma({
      // @ts-expect-error a slot is unique
      slot: { upsert: { where: { entity: 'x' }, create: { at: 'x' }, update: {} } },
    });
    // @ts-expect-error a person has no versions
    void say.drizzle({ person: { update: { set: { name: 'x' }, where: { name: 'y' } } } });
    // @ts-expect-error `update` is said by the archetype
    defineSchema({ plan: { ...schema.plan, update: true } });
  });
  expect(ana.person).not.toHaveProperty('updateMany');
});
