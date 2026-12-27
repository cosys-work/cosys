# 8. The shape they share

`Maybe`, `Result` and `List` all have `map` and `flatMap`. Each one puts values in a context: a value that may be missing, one that may have failed, any number of values. The words functor, applicative and monad name what a context can do.

## Functor

A functor has a `map` that changes the contents and leaves the context alone. There are two laws: mapping `identity` changes nothing, and mapping `f` then `g` is the same as mapping both at once.

```ts
import { type Functor, Laws, List, Maybe, pipe, Result } from '@cosys/func';

const half = (n: number): number => n / 2;
const label = (n: number): string => `n${n}`;

Laws.functor(Maybe.monad, [Maybe.just(4), Maybe.nothing], half, label); // => []
```

This `map` passes the type checker but breaks both laws, because it also reverses the list:

```ts
const backwards: Functor<List.ListF> = {
  map: (f) => (items) => items.map(f).reverse(),
};

Laws.functor(backwards, [[1, 2]], half, label).map((v) => v.law); // => ['identity', 'composition']
```

## Applicative

An applicative can also put a plain value in the context (`pure`), and apply a function in the context to a value in the context (`apply`). That is what it takes to combine several independent values:

```ts
const add =
  (a: number) =>
  (b: number): number =>
    a + b;

pipe(Maybe.just(add), Maybe.apply(Maybe.just(2)), Maybe.apply(Maybe.just(3))); // => { type: 'just', value: 5 }
pipe(
  Maybe.just(add),
  Maybe.apply(Maybe.just(2)),
  Maybe.apply(Maybe.nothing as Maybe.Maybe<number>),
); // => { type: 'nothing' }
```

`List.traverse` needs only those operations, so it works for every applicative. It maps with a function that answers in a context, and gives one context holding the whole list:

```ts
const known = (n: number): Maybe.Maybe<number> => (n > 0 ? Maybe.just(n) : Maybe.nothing);

List.traverse(Maybe.monad)(known)([1, 2]); // => { type: 'just', value: [1, 2] }
List.traverse(Maybe.monad)(known)([1, -2]); // => { type: 'nothing' }
```

With the list applicative, the same function gives every combination:

```ts
List.traverse(List.monad)((coin: string) => [`${coin}: heads`, `${coin}: tails`])(['a', 'b']);
// => [
//   ['a: heads', 'b: heads'],
//   ['a: heads', 'b: tails'],
//   ['a: tails', 'b: heads'],
//   ['a: tails', 'b: tails'],
// ]
```

## Monad

A monad adds `flatMap`, which many books call `bind`. The next step can look at the last step's value before deciding what to do. An applicative's steps are fixed in advance.

Its laws match the two in chapter 2. `pure` changes nothing on either side, as `identity` did, and the grouping of the steps does not matter.

```ts
const reciprocal = (n: number): Maybe.Maybe<number> =>
  n === 0 ? Maybe.nothing : Maybe.just(1 / n);
const rootOf = (n: number): Maybe.Maybe<number> =>
  n < 0 ? Maybe.nothing : Maybe.just(Math.sqrt(n));

Laws.monad(Maybe.monad, [Maybe.just(4), Maybe.just(0), Maybe.nothing], 4, reciprocal, rootOf); // => []
```

`pure` and `flatMap` are enough to work out the rest. The library's `monad` function does it:

```ts
import { monad } from '@cosys/func';

const fromTwo = monad<Result.ResultF<string>>({ pure: Result.pass, flatMap: Result.flatMap });

fromTwo.map(half)(Result.pass(8)); // => { type: 'pass', value: 4 }
```

## How the types work

TypeScript cannot take "some context, whichever it is" as a type parameter. `TypeLambda` works around that. `MaybeF` stands for `Maybe` without its argument, and `Kind<MaybeF, number>` fills the argument in and gives `Maybe<number>`. You need this only to write a context of your own, or a function such as `traverse` that works for all of them.

## Exercise

A `Logged<A>` is a value with a list of notes about how it was made. Write its monad and check the laws.

<details>
<summary>Answer</summary>

`flatMap` keeps the notes of both steps, first step first. `pure` has no notes.

```ts
import type { TypeLambda } from '@cosys/func';

interface Logged<A> {
  readonly value: A;
  readonly notes: readonly string[];
}
interface LoggedF extends TypeLambda {
  readonly Type: Logged<this['In']>;
}

const logged = monad<LoggedF>({
  pure: (value) => ({ value, notes: [] }),
  flatMap: (f) => (before) => {
    const after = f(before.value);
    return { value: after.value, notes: [...before.notes, ...after.notes] };
  },
});

const doubled = (n: number): Logged<number> => ({ value: n * 2, notes: [`doubled ${n}`] });
const shown = (n: number): Logged<string> => ({ value: `${n}`, notes: [`showed ${n}`] });

pipe(doubled(3), logged.flatMap(shown)); // => { value: '6', notes: ['doubled 3', 'showed 6'] }
Laws.monad(logged, [doubled(1), logged.pure(5)], 3, doubled, shown); // => []
```

The laws hold because lists of notes are a monoid under joining, with the empty list as `empty`.

</details>

Next: [Work to be done later](09-tasks.md)
