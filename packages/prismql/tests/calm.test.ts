import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { answerExtends, evaluate, Held, needOf, parseRequest, type ReadRequest } from '../src/index.ts';
import { readGen, recordGen, schema } from './fixture.test-util.ts';

const read = (x: object): ReadRequest => parseRequest(schema, x) as ReadRequest;
const need = (op: string, concept: string, args: object): string => {
  const n = needOf(schema, read({ op, concept, args }));
  return n.standing === 'free' ? 'free' : n.kind;
};
/** Fewer records and more of them: a set and one that extends it. */
const grow = (r: () => number): [Rec[], Rec[]] => {
  const less = gen.array(recordGen, 6)(r);
  return [less, [...less, ...gen.array(recordGen, 5)(r)]];
};
const once = (rs: Rec[]): Rec[] => [...new Map(rs.map((x) => [x.id, x])).values()];
const answer = (rs: Rec[], q: ReadRequest, free: boolean): unknown =>
  evaluate(new Held(schema, once(rs), q.op === 'findUnique' ? undefined : q.args.asOf), q, free);

describe('Complete CALM, read off the request', () => {
  it('a record that is closed brings back nothing it replaced or ended', () => {
    const r = mulberry32(12);
    let later = 0;
    for (let i = 0; i < 8000; i++) {
      const all = once(gen.array(recordGen, 9)(r));
      const shut = all.map((x) =>
        r() < 0.4 ? { ...x, entity: '', body: { '@redacted': [] } } : x,
      );
      const [before, after] = [new Held(schema, all), new Held(schema, shut)];
      expect(after.records.every((x) => x.entity !== '')).toBe(true);
      for (const x of after.records)
        for (const role of ['supersedes', 'retracts'] as const) {
          const was = before.later(x, role);
          expect(after.later(x, role)).toEqual(expect.arrayContaining(was));
          later += was.length;
        }
    }
    expect(later).toBeGreaterThan(1000);
  });

  it('a read called free only ever extends its answer', () => {
    const r = mulberry32(11);
    let free = 0;
    let moved = 0;
    for (let i = 0; i < 20_000; i++) {
      const q = read(readGen(r));
      if (needOf(schema, q).standing !== 'free') continue;
      const [less, more] = grow(r);
      const a = answer(less, q, true);
      const b = answer(more, q, true);
      free++;
      if (JSON.stringify(a) !== JSON.stringify(b)) moved++;
      if (!answerExtends(a, b))
        throw new Error(`run ${i}: ${JSON.stringify({ q, less, more, a, b })}`);
    }
    expect(free).toBeGreaterThan(3000);
    expect(moved).toBeGreaterThan(1000);
  });

  it('each reason to wait has records that take the answer back', () => {
    // If a rule here were over-cautious, no pair of sets would break its answer.
    const cases: [string, string, object][] = [
      ['findMany', 'person', {}],
      ['findMany', 'reading', { take: 1 }],
      ['findMany', 'person', { versions: 'all', where: { readings: { none: {} } } }],
      ['findMany', 'person', { versions: 'all', where: { readings: { every: { value: 1 } } } }],
      ['findMany', 'person', { versions: 'all', where: { NOT: { readings: { some: {} } } } }],
      ['aggregate', 'reading', { _avg: { value: true } }],
      ['aggregate', 'reading', { _sum: { drift: true } }],
      ['aggregate', 'person', { _count: true }],
      ['findMany', 'reading', { include: { person: { include: { readings: true } } }, take: 2 }],
    ];
    for (const [op, concept, args] of cases) {
      const q = read({ op, concept, args });
      expect(needOf(schema, q).standing, JSON.stringify(args)).toBe('commitment');
      const r = mulberry32(5);
      let broken = false;
      for (let i = 0; i < 30_000 && !broken; i++) {
        const [less, more] = grow(r);
        broken = !answerExtends(answer(less, q, true), answer(more, q, true));
      }
      expect(broken, `no records take back ${op} ${JSON.stringify(args)}`).toBe(true);
    }
  });

  it('names which commitment each read waits for', () => {
    expect(need('findMany', 'reading', {})).toBe('free');
    expect(need('findMany', 'person', {})).toBe('close');
    expect(need('findMany', 'person', { versions: 'all' })).toBe('free');
    // A `one` relation names its record by id; a `many` relation hides the replaced.
    expect(need('findMany', 'reading', { include: { person: true } })).toBe('free');
    expect(need('findMany', 'reading', { where: { NOT: { person: { none: {} } } } })).toBe('free');
    expect(need('findMany', 'reading', { include: { notes: true } })).toBe('close');
    expect(need('findMany', 'reading', { include: { notes: true }, versions: 'all' })).toBe('free');
    expect(need('aggregate', 'reading', { _sum: { value: true } })).toBe('free');
    expect(need('findUnique', 'booking', { where: { id: 'x' } })).toBe('free');
    expect(need('findUnique', 'booking', { where: { slot: '9:00' } })).toBe('choose');
    expect(need('aggregate', 'stock', { where: { entity: 's' }, _sum: { change: true } })).toBe(
      'order',
    );
    expect(() => need('aggregate', 'stock', { _sum: { change: true } })).toThrow(
      /read whole for one entity/,
    );
  });
});
