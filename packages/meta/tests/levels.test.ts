import { describe, expect, it } from 'vitest';

import {
  algebraic,
  allOf,
  among,
  andThen,
  archetype,
  ARCHETYPES,
  categorical,
  concept,
  declarationText,
  extend,
  follow,
  forAll,
  gen,
  has,
  hasVersions,
  latestMerge,
  many,
  match,
  maxMerge,
  mergeLaws,
  metatype,
  METATYPES,
  monoidal,
  needsSeal,
  number,
  numerical,
  one,
  parseArchetype,
  parseKind,
  parseMetatype,
  path,
  product,
  productMerge,
  Registry,
  ruleOf,
  sumMerge,
  text,
  versioned,
  within,
  type Archetype,
  type Gen,
  type Metatype,
  type Rec,
  type Shape,
} from '../src/index.ts';

const shape =
  (depth: number): Gen<Shape> =>
  (r) =>
    depth === 0 || r() < 0.6
      ? { _tag: gen.pick(ARCHETYPES)(r) }
      : {
          _tag: 'product',
          parts: Object.fromEntries(
            ['a', 'b', 'c'].slice(0, gen.int(1, 3)(r)).map((k) => [k, shape(depth - 1)(r)]),
          ),
        };
const drawn: Gen<Archetype> = (r) =>
  r() < 0.4 ? { _tag: 'versioned', of: shape(3)(r) } : shape(3)(r);
const domain: Gen<Metatype> = (r) => {
  const [first, ...more] = Array.from({ length: gen.int(1, 3)(r) }, () => gen.pick(METATYPES)(r));
  return allOf(first as Metatype['_tag'] & (typeof METATYPES)[number], ...more);
};
const sent = <T>(x: T): unknown => JSON.parse(JSON.stringify(x));

describe('the kernel archetypes', () => {
  it('are the same after they were sent and read again', () => {
    forAll('parse', drawn, (a) => {
      expect(parseArchetype(sent(a))).toEqual(a);
      return true;
    });
  });

  it('are read from a plain name, as concepts gave them before', () => {
    for (const name of ARCHETYPES) expect(parseArchetype(name)).toEqual({ _tag: name });
    expect(versioned('categorical')).toEqual(versioned(categorical));
  });

  it('refuse what is none of them', () => {
    const deep = Array.from({ length: 10 }).reduce<unknown>(
      (of) => ({ _tag: 'product', parts: { a: of } }),
      'monoidal',
    );
    for (const x of [
      ...['fluid', 'versioned', 'toString', null, 1, [], {}],
      { _tag: 'versioned' },
      { _tag: 'versioned', of: { _tag: 'versioned', of: 'monoidal' } },
      { _tag: 'numerical', extra: 1 },
      { _tag: 'product', parts: {} },
      { _tag: 'product', parts: { 'a b': 'monoidal' } },
      { _tag: 'product', parts: { a: { _tag: 'versioned', of: 'monoidal' } } },
      deep,
    ])
      expect(() => parseArchetype(x), JSON.stringify(x)).toThrow();
  });

  it('do not compile with a case missing, or with a version of a version', () => {
    const name = (a: Archetype): string =>
      match(a, {
        ephemeral: () => 'e',
        numerical: () => 'n',
        monoidal: () => 'm',
        categorical: () => 'c',
        algebraic: () => 'a',
        least: () => 'l',
        any: () => 'any',
        every: () => 'every',
        ranked: () => 'r',
        product: ({ parts }) => Object.keys(parts).join(),
        versioned: ({ of }) => `v ${of._tag}`,
      });
    expect(name(versioned(product({ total: monoidal, place: algebraic })))).toBe('v product');
    // @ts-expect-error the other cases are missing
    const some = (a: Archetype): string => match(a, { ephemeral: () => 'e' });
    expect(some(parseArchetype('ephemeral'))).toBe('e');
    // @ts-expect-error a version has no versions of its own
    expect(() => versioned(versioned(monoidal))).toThrow(/no versions of its own|not one of/);
  });

  it('say whether they have versions, and need a seal when a part of them does', () => {
    expect(hasVersions(versioned(numerical))).toBe(true);
    expect(ARCHETYPES.some(hasVersions)).toBe(false);
    forAll('seal', shape(2), (a) => {
      expect(needsSeal(versioned(a))).toBe(needsSeal(a));
      expect(needsSeal(versioned(a), { oneCurrent: true })).toBe(true);
      expect(needsSeal(product({ a, b: numerical }))).toBe(needsSeal(a));
      expect(ruleOf(product({ a, b: numerical })).coordinationFree).toBe(
        ruleOf(a).coordinationFree,
      );
      return true;
    });
    const total = product({ total: monoidal, seen: numerical });
    expect(needsSeal(total)).toBe(false);
    expect(needsSeal(total, { parts: { total: { bound: true } } })).toBe(true);
  });

  it('merge a product part by part, which is a join when every part is', () => {
    const latest: Gen<{ stamp: number; id: string; value: number }> = (r) => {
      const stamp = gen.int(1, 3)(r);
      const value = gen.int(0, 2)(r);
      return { stamp, id: `${stamp}:${value}`, value };
    };
    const joins = productMerge({ high: maxMerge, last: latestMerge<number>() });
    expect(joins).toMatchObject({ commutative: true, idempotent: true });
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    mergeLaws('joins', { ...joins, equals: same }, (r) => ({
      high: gen.int(-3, 3)(r),
      last: latest(r),
    }));
    const sums = productMerge({ high: maxMerge, total: sumMerge });
    expect(sums).toMatchObject({ commutative: true, idempotent: false });
    mergeLaws('sums', sums, (r) => ({
      high: gen.int(-3, 3)(r),
      total: gen.int(-3, 3)(r),
    }));
  });
});

describe('the kernel metatypes', () => {
  it('come together in any order, and one with itself is itself', () => {
    const three: Gen<[Metatype, Metatype, Metatype]> = (r) => [domain(r), domain(r), domain(r)];
    forAll('allOf', three, ([a, b, c]) => {
      expect(allOf(a, b)).toEqual(allOf(b, a));
      expect(allOf(a, allOf(b, c))).toEqual(allOf(allOf(a, b), c));
      expect(allOf(a, a)).toEqual(a);
      expect(parseMetatype(sent(allOf(a, b)))).toEqual(allOf(a, b));
      return true;
    });
    for (const x of [
      'geological',
      { _tag: 'allOf', parts: [] },
      { _tag: 'allOf', parts: ['medical'] },
    ])
      expect(() => parseMetatype(x)).toThrow();
  });
});

const clinical = metatype({
  name: 'clinical',
  version: 1,
  rules: [has('unit')],
});
const bounded = archetype({
  name: 'bounded',
  version: 1,
  rules: [within('value', { min: 0, max: 50 }), among('unit', ['mmol/L', 'mg/dL'])],
});
const reading = concept({
  name: 'reading',
  version: 1,
  metatype: 'medical',
  archetype: numerical,
  kinds: [clinical, bounded],
  fields: { value: number(), unit: text(), note: text({ optional: true }) },
  relations: { patient: one('patient', 'patient') },
});

describe("a user's own metatypes and archetypes", () => {
  const registry = new Registry([reading.concept]);
  const rec = (body: unknown): Rec => ({
    ...{
      id: 'x',
      concept: 'reading@1',
      author: 'ana',
      stamp: 1,
      entity: 'e',
      refs: [],
    },
    body,
  });

  it('narrow what a record holds', () => {
    expect(registry.refusal(rec({ value: 6, unit: 'mmol/L' }))).toBeNull();
    expect(registry.refusal(rec({ value: 6 }))).toBe('unit is missing, which clinical@1 asks for');
    expect(registry.refusal(rec({ value: 60, unit: 'mmol/L' }))).toMatch(/value is outside/);
    expect(registry.refusal(rec({ value: 6, unit: 'stone' }))).toMatch(/unit is not one of/);
    expect(registry.refusal(rec(null))).toBeNull();
  });

  it('are the same after they were sent, and refused where they are none', () => {
    for (const k of [clinical, bounded]) expect(parseKind(sent(k))).toEqual(k);
    const bad = [
      ...[null, {}, { ...clinical, _tag: 'numerical' }, { ...clinical, merge: 'last' }],
      ...[
        { ...clinical, version: '1.5' },
        { ...clinical, name: 'versioned' },
      ],
      ...[
        { _tag: 'erases', field: 'unit' },
        { _tag: 'has' },
        { _tag: 'has', field: 'unit', min: 1 },
        { _tag: 'among', field: 'unit', values: [1] },
        { _tag: 'within', field: 'unit', min: '1' },
      ].map((rule) => ({ ...clinical, rules: [rule] })),
    ];
    for (const x of bad) expect(() => parseKind(x), JSON.stringify(x)).toThrow();
    const kinds = [{ ...clinical, rules: [{ _tag: 'erases', field: 'unit' }] }] as never;
    expect(() => new Registry([{ ...reading.concept, kinds }])).toThrow(/reading@1: rule erases/);
  });

  it('change nothing in how records merge', () => {
    const { archetype: a } = reading.concept;
    expect(ruleOf(a)).toEqual(ruleOf('numerical'));
    expect(declarationText(reading)).toContain('"name":"bounded"');
  });

  it('are the same whatever order their rules and they were given in', () => {
    const again = { ...clinical, rules: [...clinical.rules] };
    const both = metatype({
      name: 'both',
      version: 1,
      from: [clinical, clinical],
      rules: [has('at')],
    });
    expect(both).toEqual(metatype({ name: 'both', version: 1, rules: [has('unit'), has('at')] }));
    const other = concept({
      ...{
        name: 'reading',
        version: 1,
        metatype: 'medical',
        archetype: 'numerical',
      },
      kinds: [bounded, again, clinical],
      fields: { note: text({ optional: true }), unit: text(), value: number() },
      relations: { patient: one('patient', 'patient') },
    });
    expect(declarationText(other)).toBe(declarationText(reading));
  });

  it('are refused where they take a name of the kernel, or no record could keep to them', () => {
    expect(() => archetype({ name: 'monoidal', version: 1 })).toThrow(/kernel's own/);
    expect(() => archetype({ name: 'Mine', version: 1 })).toThrow(/lower case/);
    expect(() => metatype({ name: 'mine', version: 0 })).toThrow(/whole number/);
    const made = (kinds: (typeof clinical)[], fields = {}) =>
      concept({
        name: 'c',
        version: 1,
        metatype: 'medical',
        archetype: 'numerical',
        kinds,
        fields,
      });
    expect(() => made([clinical])).toThrow(/unit is no field/);
    expect(() => made([clinical], { unit: text({ optional: true }) })).toThrow(/is optional/);
    expect(() => made([clinical, { ...clinical, rules: [] }], { unit: text() })).toThrow(
      /two ways/,
    );
  });
});

const plan = concept({
  name: 'care-plan',
  version: 1,
  metatype: 'medical',
  archetype: versioned(categorical),
  fields: { goal: text() },
  relations: { patient: one('patient', 'patient') },
});
const patient = concept({
  name: 'patient',
  version: 1,
  metatype: 'organisational',
  archetype: versioned('categorical'),
  fields: { name: text() },
  relations: {
    clinic: one('clinic', 'clinic'),
    readings: many('reading', 'patient'),
  },
});
const clinic = concept({
  name: 'clinic',
  version: 1,
  metatype: 'organisational',
  archetype: 'categorical',
  fields: { name: text() },
  relations: { patients: many('patient', 'clinic') },
});

describe('concepts', () => {
  it('say in their type whether they have versions', () => {
    const tag: 'versioned' = plan.concept.archetype._tag;
    expect(tag).toBe('versioned');
    // @ts-expect-error a clinic here has none
    const none: 'versioned' = clinic.concept.archetype._tag;
    expect(none).toBe('categorical');
  });

  it('are extended by what they lack, and keep what they had', () => {
    const more = extend(plan, {
      ...{ name: 'diabetes-plan', version: 1 },
      fields: { next: number({ min: 0 }) },
      relations: { clinic: one('clinic', 'clinic') },
    });
    expect(more.concept).toMatchObject({
      archetype: plan.concept.archetype,
      roles: ['clinic', 'patient'],
    });
    expect(Object.keys(more.fields)).toEqual(['goal', 'next']);
    const next: 'number' = more.fields.next.type;
    expect(next).toBe('number');
    expect(() => extend(plan, { name: 'x', version: 1, fields: { goal: number() } })).toThrow(
      /goal already/,
    );
    expect(() => extend(plan, { name: 'x', version: 1, fields: { patient: text() } })).toThrow(
      /patient already/,
    );
  });

  it('are refused with a field that is a relation too, or a level there is not', () => {
    const o = {
      name: 'c',
      version: 1,
      metatype: 'medical',
      archetype: 'numerical',
    } as const;
    expect(() => concept({ ...o, fields: { a: text() }, relations: { a: one('c', 'a') } })).toThrow(
      /both/,
    );
    expect(() => concept({ ...o, fields: { 'a b': text() } })).toThrow(/cannot name/);
    // @ts-expect-error there is no such archetype
    expect(() => concept({ ...o, archetype: 'fluid', fields: {} })).toThrow(/fluid is not one of/);
  });
});

describe('relations', () => {
  const all = { plan, patient, clinic, reading };
  const rec = (id: string, key: string, refs: Rec['refs'] = []): Rec => ({
    ...{ id, concept: key, author: 'ana', stamp: 1, entity: id, body: {} },
    refs,
  });
  const to = (role: string, target: string) => ({ role, target });
  const [c1, c2] = [rec('c1', 'clinic@1'), rec('c2', 'clinic@1')];
  const p1 = rec('p1', 'patient@1', [to('clinic', 'c1')]);
  const p2 = rec('p2', 'patient@1', [to('clinic', 'c1')]);
  const [r1, r2, r3] = ['p1', 'p2', 'p1'].map((p, i) =>
    rec(`r${i + 1}`, 'reading@1', [to('patient', p)]),
  ) as [Rec, Rec, Rec];
  const x = rec('x', 'care-plan@1', [to('patient', 'p1')]);
  const records = [c1, c2, p1, p2, r1, r2, r3, x];
  const ids = (rs: Rec[]) => rs.map((r) => r.id);

  it('are followed one after the other', () => {
    const home = path(all, 'plan', 'patient', 'clinic');
    expect(home).toMatchObject({ from: 'plan', to: 'clinic', kind: 'one' });
    expect(ids(follow(all, records, x, home))).toEqual(['c1']);
    const there = path(all, 'clinic', 'patients', 'readings');
    expect(there.kind).toBe('many');
    expect(ids(follow(all, records, c1, there))).toEqual(['r1', 'r2', 'r3']);
    expect(follow(all, records, c2, there)).toEqual([]);
    expect(follow(all, records, x, there)).toEqual([]);
  });

  it('compose as arrows do: in any grouping, with a path of no steps that changes nothing', () => {
    const [f, g, h] = [
      path(all, 'plan', 'patient'),
      path(all, 'patient', 'clinic'),
      path(all, 'clinic', 'patients'),
    ];
    expect(andThen(andThen(f, g), h)).toEqual(andThen(f, andThen(g, h)));
    expect(andThen(f, g)).toEqual(path(all, 'plan', 'patient', 'clinic'));
    expect(andThen(path(all, 'plan'), f)).toEqual(f);
    expect(andThen(f, path(all, 'patient'))).toEqual(f);
    const step = follow(all, records, x, f).flatMap((r) => follow(all, records, r, g));
    expect(step).toEqual(follow(all, records, x, andThen(f, g)));
    expect(() => andThen(g, f)).toThrow(/not followed/);
    expect(() => path(all, 'plan', 'clinic')).toThrow(/no relation clinic/);
    expect(() => path(all, 'nowhere')).toThrow(/not declared/);
  });
});
