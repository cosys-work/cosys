# 9. Work to be done later

A promise has already started by the time you hold it, and its type does not say how it may fail. A `Task` is a function that starts the work when you call it and resolves to a `Result`:

```ts
import { pipe, Result, Task } from '@cosys/func';

const steps: string[] = [];

const load = (name: string): Task.Task<string, number> =>
  Task.attempt(
    async () => {
      steps.push(`load ${name}`);
      if (name === 'missing') throw new Error('no such file');
      return name.length;
    },
    (thrown) => `${name}: ${(thrown as Error).message}`,
  );

const task = load('notes');
steps; // => []
```

Nothing has been loaded yet. Call the task to start it:

```ts
await task(); // => { type: 'pass', value: 5 }
steps; // => ['load notes']
```

`attempt` catches what the code throws as well as a promise that rejects:

```ts
await load('missing')(); // => { type: 'fail', error: 'missing: no such file' }
```

## Building before running

`map` and `flatMap` build a larger task from a smaller one. The work still waits:

```ts
const twoFiles = pipe(
  load('a'),
  Task.flatMap((first) =>
    pipe(
      load('bcd'),
      Task.map((second) => first + second),
    ),
  ),
);

await twoFiles(); // => { type: 'pass', value: 4 }
```

With `flatMap` the second load starts after the first has finished. When the tasks do not depend on each other, `all` starts them together and keeps the values in order:

```ts
await Task.all([load('ab'), load('c')])(); // => { type: 'pass', value: [2, 1] }
await Task.all([load('ab'), load('missing')])(); // => { type: 'fail', error: 'missing: no such file' }
```

`all` waits for every task even when one fails, so none is still running when you get the answer.

## Trying again

A promise cannot be run twice. A task can, which makes a retry simple:

```ts
let runs = 0;
const flaky = Task.attempt(
  () => {
    runs += 1;
    if (runs < 3) throw new Error('busy');
    return 'done';
  },
  () => 'busy',
);

await Task.retry(5)(flaky)(); // => { type: 'pass', value: 'done' }
runs; // => 3
```

## Exercise

Write `withFallback`, which runs a second task if the first one fails.

<details>
<summary>Answer</summary>

```ts
const withFallback =
  <F, B>(other: Task.Task<F, B>) =>
  <E, A>(first: Task.Task<E, A>): Task.Task<F, A | B> =>
  async () => {
    const r = await first();
    return Result.isPass(r) ? r : other();
  };

await pipe(load('missing'), withFallback(load('spare')))(); // => { type: 'pass', value: 5 }
```

</details>

Next: [`@cosys/graphoidal`](../../graphoidal/tutorial/README.md), on graphs, whose paths compose the way functions do.
