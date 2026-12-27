import * as Result from './result.js';
/** Runs the handler for the case `value` holds. Leaving out a case is a type error. */
export const matchTag = (value, handlers) => handlers[value.type](value);
/**
 * Makes a name for the values of `T` that pass `check`. Give `T` through the check's parameter:
 * `nominator('Even', (n: number) => n % 2 === 0)`.
 */
export const nominator = (name, check) => {
    const is = (value) => check(value);
    return {
        name,
        is,
        make: (value) => is(value) ? Result.pass(value) : Result.fail({ type: 'not-named', name, value }),
    };
};
