# 1. Values and types

A value is a piece of data. A type says which values are allowed.

```ts
const clue: number = 42;
clue; // => 42
```

The type `number` allows every number. A literal type allows exactly the value it names, so this constant can hold nothing but 42:

```ts
const answer: 42 = 42;
answer; // => 42
```

Literal types are most useful joined with `|`, which reads as "or". A die has six faces:

```ts
type Face = 1 | 2 | 3 | 4 | 5 | 6;

const faces: readonly Face[] = [1, 2, 3, 4, 5, 6];
```

`readonly` means nobody can add to the list or change what is in it. You can pass the list to other functions without worrying that one of them will change it.

## A fair die

`Math.random()` gives a number from 0 up to, but not including, 1. Six equal parts of that range give the six faces:

```ts
const faceFor = (random: number): Face => faces[Math.floor(random * 6)] ?? 6;

faceFor(0); // => 1
faceFor(0.5); // => 4
faceFor(0.999); // => 6
```

`faceFor` takes the random number as an argument. It gives the same face for the same number every time, so it can be tested. Only the caller deals with chance: `faceFor(Math.random())`.

A function whose answer depends only on its arguments, and which does nothing else, is called pure. Reading a clock, rolling a random number and printing to the screen are side effects. Programs need them. Keeping them in a few places, near where the program starts, leaves the rest easy to test.

## Values that say what they are

An object can carry a `type` field with a literal type. A union of such objects is a set of cases, and the field tells them apart:

```ts
import { matchTag } from '@cosys/func';

type Shape =
  | { readonly type: 'circle'; readonly radius: number }
  | { readonly type: 'square'; readonly side: number };

const area = (shape: Shape): number =>
  matchTag(shape, {
    circle: ({ radius }) => Math.PI * radius ** 2,
    square: ({ side }) => side ** 2,
  });

area({ type: 'square', side: 3 }); // => 9
```

Add a third shape and `area` stops compiling until it has a handler for it. Most of this library is built on values like these.

## Exercise

Write `opposite`, which gives the face on the underside of a die. Opposite faces add up to 7. What happens if you give the function the return type `Face` and compute `7 - face`?

<details>
<summary>Answer</summary>

The compiler knows that `7 - face` is a number and no more than that, so it refuses it as a `Face`. A table of the six cases satisfies it:

```ts
const under: { readonly [F in Face]: Face } = { 1: 6, 2: 5, 3: 4, 4: 3, 5: 2, 6: 1 };
const opposite = (face: Face): Face => under[face];

opposite(2); // => 5
faces.every((face) => face + opposite(face) === 7); // => true
```

</details>

Next: [Functions and pipes](02-functions.md)
