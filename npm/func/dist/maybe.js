/** A value that is there. */
export const just = (value) => ({ type: 'just', value });
/** No value. */
export const nothing = { type: 'nothing' };
/** Whether there is a value. */
export const isJust = (ma) => ma.type === 'just';
/** Whether there is none. */
export const isNothing = (ma) => ma.type === 'nothing';
/** `null` and `undefined` become nothing. `0`, `''` and `false` are values, and are kept. */
export const fromNullable = (a) => a === null || a === undefined ? nothing : just(a);
/** Keeps `a` if it passes the check. */
export const fromPredicate = (check) => (a) => check(a) ? just(a) : nothing;
/** Leaves the context: one function for each case. */
export const match = (cases) => (ma) => ma.type === 'just' ? cases.just(ma.value) : cases.nothing();
/** Changes the value, if there is one. */
export const map = (f) => (ma) => ma.type === 'just' ? just(f(ma.value)) : nothing;
/** Runs a next step that may itself find nothing. */
export const flatMap = (f) => (ma) => ma.type === 'just' ? f(ma.value) : nothing;
/** Applies a function that may be missing to a value that may be missing. */
export const apply = (ma) => (mf) => mf.type === 'just' ? map(mf.value)(ma) : nothing;
/** Keeps the value only if it passes the check. */
export const filter = (check) => (ma) => ma.type === 'just' && check(ma.value) ? ma : nothing;
/** The value, or a fallback worked out only when it is needed. */
export const getOrElse = (fallback) => (ma) => ma.type === 'just' ? ma.value : fallback();
/** This one if it holds a value, else the other. */
export const orElse = (other) => (ma) => ma.type === 'just' ? ma : other();
/** Every value, if none is missing. */
export const all = (items) => {
    const values = [];
    for (const item of items) {
        if (item.type === 'nothing')
            return nothing;
        values.push(item.value);
    }
    return just(values);
};
/** The monad of values that may be missing. */
export const monad = { pure: just, map, apply, flatMap };
