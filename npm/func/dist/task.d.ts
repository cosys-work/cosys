import type { Monad, TypeLambda } from './kind.js';
import * as Result from './result.js';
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
export declare const fromResult: <E, A>(r: Result.Result<E, A>) => Task<E, A>;
/** A task that passes with this value. */
export declare const pass: <A>(value: A) => Task<never, A>;
/** A task that fails with this error. */
export declare const fail: <E>(error: E) => Task<E, never>;
/** Wraps code that may throw or reject. */
export declare const attempt: <E, A>(run: () => A | Promise<A>, onThrow: (thrown: unknown) => E) => Task<E, A>;
/** Changes the value the task will give. */
export declare const map: <A, B>(f: (a: A) => B) => (<E>(task: Task<E, A>) => Task<E, B>);
/** Changes the error the task will give. */
export declare const mapFail: <E, F>(f: (e: E) => F) => (<A>(task: Task<E, A>) => Task<F, A>);
/** Starts the next task when this one has passed. */
export declare const flatMap: <A, F, B>(f: (a: A) => Task<F, B>) => (<E>(task: Task<E, A>) => Task<E | F, B>);
/** Runs the function's task first, then the value's. */
export declare const apply: <E, A>(task: Task<E, A>) => (<F, B>(taskF: Task<F, (a: A) => B>) => Task<E | F, B>);
/** Runs every task at once. The values keep the tasks' order, and so does the choice of failure. */
export declare const all: <E, A>(tasks: Iterable<Task<E, A>>) => Task<E, readonly A[]>;
/** Runs a task again after a failure, up to `times` runs in all. */
export declare const retry: (times: number) => (<E, A>(task: Task<E, A>) => Task<E, A>);
/** The monad of tasks, for a fixed error type. */
export declare const monad: <E>() => Monad<TaskF<E>>;
