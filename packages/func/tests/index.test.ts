import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  compose,
  constant,
  Either,
  flip,
  flow,
  List,
  matchTag,
  Maybe,
  type Nom,
  nominator,
  pipe,
  Result,
  Task,
} from '../src/index.ts';

const add = (a: number) => (b: number) => a + b;

describe('functions', () => {
  it('run in the order they say', () => {
    const twice = (n: number): number => n * 2;
    expect(pipe(3, add(1), twice)).toBe(8);
    expect(flow(add(1), twice)(3)).toBe(8);
    expect(compose(add(1), twice)(3)).toBe(7);
    expect(flip((a: number) => (b: number) => a - b)(1)(3)).toBe(2);
    expect(constant(4)()).toBe(4);
  });
});

describe('Maybe', () => {
  it('keeps the values that only look empty', () => {
    expect([0, '', false].map(Maybe.fromNullable)).toEqual([0, '', false].map(Maybe.just));
    expect(Maybe.fromNullable(null)).toBe(Maybe.nothing);
    expect(Maybe.just(5)).toEqual({ type: 'just', value: 5 });
  });

  it('works out a fallback only when it is needed', () => {
    const fallback = vi.fn(() => 9);
    expect(pipe(Maybe.just(1), Maybe.getOrElse(fallback))).toBe(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(pipe(Maybe.nothing, Maybe.getOrElse(fallback))).toBe(9);
  });

  it('filters, falls back and gathers', () => {
    const even = Maybe.filter((n: number) => n % 2 === 0);
    expect(even(Maybe.just(2))).toEqual(Maybe.just(2));
    expect(even(Maybe.just(1))).toEqual(Maybe.nothing);
    expect(Maybe.orElse(() => Maybe.just(2))(Maybe.nothing)).toEqual(Maybe.just(2));
    expect(Maybe.all([Maybe.just(1), Maybe.just(2)])).toEqual(Maybe.just([1, 2]));
    expect(Maybe.all([Maybe.just(1), Maybe.nothing])).toEqual(Maybe.nothing);
    expect(Maybe.fromPredicate((n: number) => n > 0)(-1)).toEqual(Maybe.nothing);
    expect(Maybe.match({ just: add(1), nothing: () => 0 })(Maybe.just(1))).toBe(2);
  });
});

describe('Either and Result', () => {
  it('changes one side at a time', () => {
    const l = Either.left('l') as Either.Either<string, number>;
    expect(Either.map(add(1))(l)).toBe(l);
    expect(Either.mapLeft((s: string) => s.length)(l)).toEqual(Either.left(1));
    expect(Either.swap(l)).toEqual(Either.right('l'));
    expect(Either.match({ left: (s: string) => s, right: add(1) })(l)).toBe('l');
  });

  it('turns a throw into a failure, and a null into neither', () => {
    const boom = new Error('boom');
    const thrown = Result.attempt(
      () => {
        throw boom;
      },
      (e) => e,
    );
    expect(thrown).toEqual(Result.fail(boom));
    expect(Result.attempt(() => null, String)).toEqual(Result.pass(null));
    expect(() => Result.getOrThrow(thrown)).toThrow(boom);
    expect(() => Result.getOrThrow(Result.fail('why'))).toThrow('the result was a failure');
  });

  it('collects the error types of its steps', () => {
    const step = (n: number): Result.Result<'small', number> =>
      n > 1 ? Result.pass(n) : Result.fail('small');
    const r = pipe(Result.pass(1) as Result.Result<'first', number>, Result.flatMap(step));
    expectTypeOf(r).toEqualTypeOf<Result.Result<'first' | 'small', number>>();
    expect(r).toEqual(Result.fail('small'));
    expect(Result.orElse(() => Result.pass(0))(r)).toEqual(Result.pass(0));
  });

  it('stops at the first failure, or reports each field', () => {
    expect(Result.all([Result.fail('a'), Result.fail('b')])).toEqual(Result.fail('a'));
    const bad = Result.validate({ a: Result.fail('x'), b: Result.pass(1), c: Result.fail(2) });
    expect(bad).toEqual(Result.fail({ a: 'x', c: 2 }));
    const good = Result.validate({ a: Result.pass('x'), b: Result.pass(1) });
    expect(good).toEqual(Result.pass({ a: 'x', b: 1 }));
    if (good.type === 'pass') expectTypeOf(good.value.b).toEqualTypeOf<number>();
  });

  it('converts to and from Maybe', () => {
    expect(Result.toMaybe(Result.fail(1))).toEqual(Maybe.nothing);
    expect(Result.fromMaybe(() => 'none')(Maybe.nothing)).toEqual(Result.fail('none'));
  });
});

describe('List', () => {
  it('finds without ever giving undefined for "not there"', () => {
    expect(List.head([])).toEqual(Maybe.nothing);
    expect(List.head([undefined])).toEqual(Maybe.just(undefined));
    expect(List.last([1, 2])).toEqual(Maybe.just(2));
    expect(List.at(-3)([1, 2])).toEqual(Maybe.nothing);
    expect(List.at(0.5)([1, 2])).toEqual(Maybe.nothing);
    expect(List.find((n: number) => n > 5)([1])).toEqual(Maybe.nothing);
    expect(List.find((n: number) => n > 0)([1])).toEqual(Maybe.just(1));
  });

  it('cuts, groups and orders', () => {
    expect(List.range(2, 5)).toEqual([2, 3, 4]);
    expect(List.range(5, 2)).toEqual([]);
    expect(List.chunk(2)([1, 2, 3])).toEqual([[1, 2], [3]]);
    expect(() => List.chunk(0)([1])).toThrow(RangeError);
    expect(List.zip(['a', 'b'])([1, 2, 3])).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
    expect(List.partition((n: number) => n > 1)([1, 2, 3])).toEqual([[2, 3], [1]]);
    expect([...List.groupBy((s: string) => s.length)(['a', 'bb', 'c'])]).toEqual([
      [1, ['a', 'c']],
      [2, ['bb']],
    ]);
    const items = [
      { k: 2, v: 'a' },
      { k: 1, v: 'b' },
      { k: 2, v: 'c' },
    ];
    expect(
      pipe(
        items,
        List.sortBy((i) => i.k),
        List.map((i) => i.v),
      ),
    ).toEqual(['b', 'a', 'c']);
    expect(items[0]?.v).toBe('a');
  });

  it('traverses with any applicative, in order', () => {
    const positive = (n: number): Maybe.Maybe<number> =>
      n > 0 ? Maybe.just(n * 2) : Maybe.nothing;
    expect(List.traverse(Maybe.monad)(positive)([1, 2, 3])).toEqual(Maybe.just([2, 4, 6]));
    expect(List.traverse(Maybe.monad)(positive)([1, 0])).toEqual(Maybe.nothing);
    expect(List.traverse(List.monad)((n: number) => [n, -n])([1, 2])).toEqual([
      [1, 2],
      [1, -2],
      [-1, 2],
      [-1, -2],
    ]);
    const many = List.range(1, 20_001);
    expect(List.traverse(Maybe.monad)(positive)(many)).toEqual(Maybe.just(many.map((n) => n * 2)));
  });
});

describe('Task', () => {
  it('does nothing until it is called, and catches both kinds of failure', async () => {
    const run = vi.fn(async () => Promise.reject(new Error('later')));
    const task = Task.attempt(run, (e) => (e as Error).message);
    expect(run).not.toHaveBeenCalled();
    expect(await task()).toEqual(Result.fail('later'));
    const sync = Task.attempt(
      (): number => JSON.parse('{'),
      () => 'bad json',
    );
    expect(await sync()).toEqual(Result.fail('bad json'));
  });

  it('retries up to the number of runs', async () => {
    let runs = 0;
    const third = Task.attempt(
      () => {
        runs += 1;
        if (runs < 3) throw new Error('not yet');
        return runs;
      },
      () => 'gave up',
    );
    expect(await Task.retry(2)(third)()).toEqual(Result.fail('gave up'));
    expect(await Task.retry(2)(third)()).toEqual(Result.pass(3));
  });

  it('starts all of them together and keeps their order', async () => {
    const started: number[] = [];
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const waits = Task.attempt(async () => (started.push(1), await gate, 1), String);
    const opens = Task.attempt(() => (started.push(2), open(), 2), String);
    expect(await Task.all([waits, opens])()).toEqual(Result.pass([1, 2]));
    expect(started).toEqual([1, 2]);
  });
});

describe('names', () => {
  const Even = nominator('Even', (n: number) => n % 2 === 0);
  type Even = Nom<'Even', number>;

  it('are given only by the check', () => {
    const half = (n: Even): number => n / 2;
    expect(Result.map(half)(Even.make(4))).toEqual(Result.pass(2));
    expect(Even.make(3)).toEqual(Result.fail({ type: 'not-named', name: 'Even', value: 3 }));
    // @ts-expect-error a plain number has not been checked
    half(4);
  });

  it('match on the case held, and insist on every case', () => {
    type Shape = { readonly type: 'dot' } | { readonly type: 'box'; readonly side: number };
    const area = (s: Shape): number => matchTag(s, { dot: () => 0, box: (b) => b.side ** 2 });
    expect(area({ type: 'box', side: 3 })).toBe(9);
    // @ts-expect-error `box` has no handler
    expect(() => matchTag<Shape, number>({ type: 'box', side: 1 }, { dot: () => 0 })).toThrow();
  });
});
