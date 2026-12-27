# 5. Names for values

TypeScript compares types by their structure. Two types with the same contents are the same type, whatever they are called:

```ts
type Metres = number;
type Feet = number;

const height: Metres = 3;
const altitude: Feet = height;
altitude; // => 3
```

This compiles, and the altitude is now wrong. A `Nom` adds a name that the compiler checks:

```ts
import { type Nom, nominator, pipe, Result } from '@cosys/func';

const Email = nominator('Email', (s: string) => /^[^@\s]+@[^@\s]+$/.test(s));
type Email = Nom<'Email', string>;

const domain = (email: Email): string => email.slice(email.indexOf('@') + 1);
```

`domain('hello')` does not compile, because a plain string has not been checked. The only way to get an `Email` is to pass the check:

```ts
pipe(Email.make('asha@example.org'), Result.map(domain)); // => { type: 'pass', value: 'example.org' }
Email.make('hello'); // => { type: 'fail', error: { type: 'not-named', name: 'Email', value: 'hello' } }
```

The check runs once, where the data comes in. Every function after that takes an `Email` and has no need to check again.

The name exists only for the compiler. At runtime an `Email` is an ordinary string:

```ts
typeof Result.getOrThrow(Email.make('asha@example.org')); // => 'string'
```

A `type` field, as in chapter 1, is the other way to name a value. It is there at runtime, so a program can look at it and choose what to do. Use the field when the program has to choose between cases, and a `Nom` to stop one kind of string or number being passed for another.

## Exercise

Give `average` a type that makes it impossible to call with an empty list.

<details>
<summary>Answer</summary>

```ts
const NonEmpty = nominator('NonEmpty', (items: readonly number[]) => items.length > 0);
type NonEmpty = Nom<'NonEmpty', readonly number[]>;

const average = (items: NonEmpty): number => items.reduce((a, b) => a + b, 0) / items.length;

pipe(NonEmpty.make([2, 4]), Result.map(average)); // => { type: 'pass', value: 3 }
pipe(NonEmpty.make([]), Result.map(average)).type; // => 'fail'
```

</details>

Next: [Lists](06-lists.md)
