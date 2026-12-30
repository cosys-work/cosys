/**
 * An answer that is kept current, taken once or for as long as someone looks.
 *
 * @module
 */

/** What is told of an answer. */
export interface Observer<T> {
  next?(value: T): void;
  /** A read failed. Nothing more comes. */
  error?(why: unknown): void;
  /** Never called: there is always another change to wait for. */
  complete?(): void;
}

/** What `subscribe` gives. After `unsubscribe` nothing more is told, not even of a read that has begun. */
export interface Subscription {
  unsubscribe(): void;
}

/** Where libraries look for an observable. */
const OBSERVABLE: unique symbol = ((Symbol as { observable?: symbol }).observable ??
  '@@observable') as never;

/**
 * The current versions, as a promise or as a stream of them:
 *
 * - `await latest` reads once.
 * - `latest.subscribe(next)` calls `next` with the answer now and with each one that differs from the last. Libraries
 *   that take an observable take this.
 * - `for await (const answer of latest)` is the same in a loop, and ends with it.
 *
 * Nothing is read before one of these is asked for. When changes come faster than they are read, those in between
 * are passed over, since only the newest answer is the latest. An async function that returns one gives its first
 * answer, as with any promise, so hand it on from a plain function.
 */
export class Latest<T> implements PromiseLike<T>, AsyncIterable<T> {
  private once: Promise<T> | undefined;

  /** @param watch calls back after each change, and gives a function that stops it. */
  constructor(
    private readonly read: () => Promise<T>,
    private readonly watch: (changed: () => void) => () => void,
    /** Two answers with one text are the same to a subscriber. */
    private readonly textOf: (value: T) => string = (value) => JSON.stringify(value),
  ) {}

  then<A = T, B = never>(
    done?: ((value: T) => A | PromiseLike<A>) | null,
    failed?: ((why: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    this.once ??= this.read();
    return this.once.then(done, failed);
  }

  subscribe(to: Observer<T> | ((value: T) => void)): Subscription {
    const observer: Observer<T> = typeof to === 'function' ? { next: to } : to;
    let [changed, reading, over] = [true, false, false];
    let last: string | undefined;
    let stop = (): void => undefined;
    const end = (): void => {
      if (over) return;
      over = true;
      stop();
    };
    const run = async (): Promise<void> => {
      if (reading) return;
      reading = true;
      while (changed && !over) {
        changed = false;
        let value: T;
        try {
          value = await this.read();
        } catch (why) {
          // One that unsubscribed in the meantime is told nothing.
          if (over) return;
          end();
          if (!observer.error) throw why;
          observer.error(why);
          return;
        }
        const text = this.textOf(value);
        if (over || text === last) continue;
        last = text;
        try {
          observer.next?.(value);
        } catch (why) {
          end();
          throw why;
        }
      }
      reading = false;
    };
    // Before the first read, so that a change during it is not missed.
    stop = this.watch(() => {
      changed = true;
      void run();
    });
    void run();
    return { unsubscribe: end };
  }

  [OBSERVABLE](): this {
    return this;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    let newest: { readonly value: T } | { readonly why: unknown } | undefined;
    let wake = (): void => undefined;
    const has = (x: typeof newest): void => {
      newest = x;
      wake();
    };
    const { unsubscribe } = this.subscribe({
      next: (value) => has({ value }),
      error: (why) => has({ why }),
    });
    try {
      for (;;) {
        if (!newest) await new Promise<void>((go) => (wake = go));
        const now = newest as unknown as { value: T } | { why: unknown };
        newest = undefined;
        if ('why' in now) throw now.why;
        yield now.value;
      }
    } finally {
      unsubscribe();
    }
  }
}
