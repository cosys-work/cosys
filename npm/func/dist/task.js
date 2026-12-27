import * as Result from './result.js';
/** A task that gives a result already in hand. */
export const fromResult = (r) => async () => r;
/** A task that passes with this value. */
export const pass = (value) => fromResult(Result.pass(value));
/** A task that fails with this error. */
export const fail = (error) => fromResult(Result.fail(error));
/** Wraps code that may throw or reject. */
export const attempt = (run, onThrow) => async () => {
    try {
        return Result.pass(await run());
    }
    catch (thrown) {
        return Result.fail(onThrow(thrown));
    }
};
/** Changes the value the task will give. */
export const map = (f) => (task) => async () => Result.map(f)(await task());
/** Changes the error the task will give. */
export const mapFail = (f) => (task) => async () => Result.mapFail(f)(await task());
/** Starts the next task when this one has passed. */
export const flatMap = (f) => (task) => async () => {
    const r = await task();
    return r.type === 'pass' ? f(r.value)() : r;
};
/** Runs the function's task first, then the value's. */
export const apply = (task) => (taskF) => flatMap((f) => map(f)(task))(taskF);
/** Runs every task at once. The values keep the tasks' order, and so does the choice of failure. */
export const all = (tasks) => async () => Result.all(await Promise.all([...tasks].map((task) => task())));
/** Runs a task again after a failure, up to `times` runs in all. */
export const retry = (times) => (task) => async () => {
    let r = await task();
    for (let run = 1; run < times && r.type === 'fail'; run += 1)
        r = await task();
    return r;
};
/** The monad of tasks, for a fixed error type. */
export const monad = () => ({ pure: pass, map, apply, flatMap });
