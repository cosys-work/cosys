import { describe, expect, it } from 'vitest';

import { Algebra, Either, equals, Laws, List, Maybe, Result, Task, monad } from '../src/index.ts';

const whole = [-7, -1, 0, 1, 2, 12];
const half = (n: number): number => n / 2;
const label = (n: number): string => `n${n}`;

describe('the algebra keeps its laws', () => {
  it.each([
    ['sum', Algebra.sum],
    ['modulo 12', Algebra.modulo(12)],
  ])('%s is a group', (name, g) => {
    const samples = name === 'sum' ? whole : [0, 1, 5, 11];
    expect(Laws.group(g, samples)).toEqual([]);
  });

  it.each([
    ['product', Algebra.product],
    ['max', Algebra.max],
    ['min', Algebra.min],
  ])('%s is a monoid', (_, m) => expect(Laws.monoid(m, whole)).toEqual([]));

  it('so are the others', () => {
    expect(Laws.monoid(Algebra.every, [true, false])).toEqual([]);
    expect(Laws.monoid(Algebra.some, [true, false])).toEqual([]);
    expect(Laws.monoid(Algebra.text, ['', 'a', 'bc'])).toEqual([]);
    expect(Laws.monoid(Algebra.list<number>(), [[], [1], [2, 3]])).toEqual([]);
    const at3 = (f: (n: number) => number, g: (n: number) => number): boolean => f(3) === g(3);
    expect(Laws.monoid(Algebra.endo<number>(), [half, (n) => n + 1, (n) => n * n], at3)).toEqual(
      [],
    );
    const both = Algebra.struct<{ n: number; s: string }>({ n: Algebra.sum, s: Algebra.text });
    expect(
      Laws.monoid(both, [
        { n: 0, s: '' },
        { n: 1, s: 'a' },
        { n: 2, s: 'b' },
      ]),
    ).toEqual([]);
  });

  it('keeps modulo on the clock face for values off it', () => {
    expect(Algebra.modulo(12).combine(-13, 0)).toBe(11);
    expect(() => Algebra.modulo(0)).toThrow(RangeError);
  });

  it('names the law and the inputs when one is broken', () => {
    const minus = Algebra.monoid(0, (a: number, b: number) => a - b);
    const [first] = Laws.monoid(minus, [1, 2]);
    expect(first).toEqual({ law: 'associativity', inputs: [1, 1, 1], left: -1, right: 1 });
    expect(Laws.monoid(minus, [1]).map((v) => v.law)).toContain('left identity');
    const noInverse = Algebra.group(
      0,
      (a: number, b: number) => a + b,
      (a) => a,
    );
    expect(Laws.group(noInverse, [1]).map((v) => v.law)).toEqual(['left inverse', 'right inverse']);
  });
});

describe('the contexts keep the laws of an applicative and a monad', () => {
  const maybes = [Maybe.just(1), Maybe.just(0), Maybe.nothing];
  const lists = [[], [1], [1, 2, 3]];
  const results: Result.Result<string, number>[] = [Result.pass(1), Result.fail('no')];
  const eithers: Either.Either<string, number>[] = [Either.right(1), Either.left('l')];

  it('Maybe', () => {
    const f = (n: number): Maybe.Maybe<number> => (n > 0 ? Maybe.just(half(n)) : Maybe.nothing);
    const g = (n: number): Maybe.Maybe<string> => (n < 9 ? Maybe.just(label(n)) : Maybe.nothing);
    expect(Laws.applicative(Maybe.monad, maybes, 4, half, label)).toEqual([]);
    expect(Laws.monad(Maybe.monad, maybes, 4, f, g)).toEqual([]);
  });

  it('List', () => {
    const f = (n: number): readonly number[] => List.range(0, n);
    const g = (n: number): readonly string[] => [label(n), label(-n)];
    expect(Laws.applicative(List.monad, lists, 4, half, label)).toEqual([]);
    expect(Laws.monad(List.monad, lists, 4, f, g)).toEqual([]);
  });

  it('Result', () => {
    const R = Result.monad<string>();
    const f = (n: number): Result.Result<string, number> =>
      n ? Result.pass(half(n)) : Result.fail('f');
    const g = (n: number): Result.Result<string, string> => Result.pass(label(n));
    expect(Laws.applicative(R, results, 4, half, label)).toEqual([]);
    expect(Laws.monad(R, results, 4, f, g)).toEqual([]);
  });

  it('Either', () => {
    const E = Either.monad<string>();
    const f = (n: number): Either.Either<string, number> =>
      n ? Either.right(half(n)) : Either.left('f');
    const g = (n: number): Either.Either<string, string> => Either.right(label(n));
    expect(Laws.applicative(E, eithers, 4, half, label)).toEqual([]);
    expect(Laws.monad(E, eithers, 4, f, g)).toEqual([]);
  });

  it('Task, compared by what it gives when run', async () => {
    const T = Task.monad<string>();
    const f = (n: number): Task.Task<string, number> => (n ? Task.pass(half(n)) : Task.fail('f'));
    const g = (n: number): Task.Task<string, string> => Task.pass(label(n));
    const agree = async <A>(a: Task.Task<string, A>, b: Task.Task<string, A>): Promise<void> =>
      expect(await a()).toEqual(await b());
    await agree(T.flatMap(f)(T.pure(4)), f(4));
    for (const t of [Task.pass(4), Task.pass(0), Task.fail('no')] as Task.Task<string, number>[]) {
      await agree(T.flatMap<number, number>(T.pure)(t), t);
      await agree(T.flatMap(g)(T.flatMap(f)(t)), T.flatMap((n: number) => T.flatMap(g)(f(n)))(t));
    }
  });

  it('a derived map and apply agree with the written ones', () => {
    const derived = monad<List.ListF>({ pure: List.of, flatMap: List.flatMap });
    const fs = [half, (n: number) => n + 1];
    expect(derived.map(half)([2, 4])).toEqual(List.map(half)([2, 4]));
    expect(derived.apply([1, 2])(fs)).toEqual(List.apply([1, 2])(fs));
  });

  it('catches a map that is not a functor', () => {
    const doubling = {
      map:
        <A, B>(f: (a: A) => B) =>
        (items: readonly A[]): readonly B[] =>
          [...items, ...items].map(f),
    };
    const broken = Laws.functor<List.ListF, number, number, string>(doubling, [[1]], half, label);
    expect(broken.map((v) => v.law)).toEqual(['identity', 'composition']);
  });
});

describe('equals', () => {
  class Secret {
    #n: number;
    constructor(n: number) {
      this.#n = n;
    }
    get n(): number {
      return this.#n;
    }
  }
  const one = new Secret(1);

  it.each([
    [NaN, NaN],
    [
      [1, [2]],
      [1, [2]],
    ],
    [
      { a: 1, b: { c: null } },
      { b: { c: null }, a: 1 },
    ],
    [new Map([['a', [1]]]), new Map([['a', [1]]])],
    [new Set([[1], [2]]), new Set([[2], [1]])],
    [new Date(5), new Date(5)],
    [one, one],
  ])('%o is %o', (a, b) => expect(equals(a, b)).toBe(true));

  it.each([
    [1, '1'],
    [null, undefined],
    [null, {}],
    [[], {}],
    [[1], [1, 2]],
    [{ a: undefined }, { b: undefined }],
    [{ a: 1 }, { a: 1, b: 2 }],
    [new Map([['a', undefined]]), new Map([['b', undefined]])],
    [new Set([[1], [1]]), new Set([[1], [2]])],
    [new Date(5), new Date(6)],
    [new Secret(1), new Secret(2)],
  ])('%o is not %o', (a, b) => {
    expect(equals(a, b)).toBe(false);
    expect(equals(b, a)).toBe(false);
  });
});
