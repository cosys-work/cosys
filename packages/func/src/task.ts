import type { Monad, TypeLambda } from './kind.ts';
import * as Result from './result.ts';

/**
 * Work to be done later that may fail. A promise has already started; a task starts when it is
 * called, and again each time it is called. Its promise resolves to a `Result`; it never rejects as
 * long as `attempt` wraps whatever might.
 */
export type Task<E, A> = () => Promise<Result.Result<E, A>>;

/** {@link Task} as a type lambda, with its error fixed. */
export interface TaskF<E> extends TypeLambda {
  /** A {@link Task} of the argument. */
  readonly Type: Task<E, this['In']>;
}

/** A task that gives a result already in hand. */
export const fromResult =
  <E, A>(r: Result.Result<E, A>): Task<E, A> =>
  async () =>
    r;

/** A task that passes with this value. */
export const pass = <A>(value: A): Task<never, A> => fromResult(Result.pass(value));

/** A task that fails with this error. */
export const fail = <E>(error: E): Task<E, never> => fromResult(Result.fail(error));

/** Wraps code that may throw or reject. */
export const attempt =
  <E, A>(run: () => A | Promise<A>, onThrow: (thrown: unknown) => E): Task<E, A> =>
  async () => {
    try {
      return Result.pass(await run());
    } catch (thrown) {
      return Result.fail(onThrow(thrown));
    }
  };

/** Changes the value the task will give. */
export const map =
  <A, B>(f: (a: A) => B): (<E>(task: Task<E, A>) => Task<E, B>) =>
  (task) =>
  async () =>
    Result.map(f)(await task());

/** Changes the error the task will give. */
export const mapFail =
  <E, F>(f: (e: E) => F): (<A>(task: Task<E, A>) => Task<F, A>) =>
  (task) =>
  async () =>
    Result.mapFail(f)(await task());

/** Starts the next task when this one has passed. */
export const flatMap =
  <A, F, B>(f: (a: A) => Task<F, B>): (<E>(task: Task<E, A>) => Task<E | F, B>) =>
  (task) =>
  async () => {
    const r = await task();
    return r.type === 'pass' ? f(r.value)() : r;
  };

/** Runs the function's task first, then the value's. */
export const apply =
  <E, A>(task: Task<E, A>): (<F, B>(taskF: Task<F, (a: A) => B>) => Task<E | F, B>) =>
  <F, B>(taskF: Task<F, (a: A) => B>) =>
    flatMap((f: (a: A) => B) => map(f)(task))(taskF);

/** Runs every task at once. The values keep the tasks' order, and so does the choice of failure. */
export const all =
  <E, A>(tasks: Iterable<Task<E, A>>): Task<E, readonly A[]> =>
  async () =>
    Result.all(await Promise.all([...tasks].map((task) => task())));

/** Runs a task again after a failure, up to `times` runs in all. */
export const retry =
  (times: number): (<E, A>(task: Task<E, A>) => Task<E, A>) =>
  (task) =>
  async () => {
    let r = await task();
    for (let run = 1; run < times && r.type === 'fail'; run += 1) r = await task();
    return r;
  };

/** The monad of tasks, for a fixed error type. */
export const monad = <E>(): Monad<TaskF<E>> => ({ pure: pass, map, apply, flatMap });
