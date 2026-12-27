/** Puts a value on the left. */
export const left = (value) => ({ type: 'left', left: value });
/** Puts a value on the right. */
export const right = (value) => ({ type: 'right', right: value });
/** Whether the value is on the left. */
export const isLeft = (e) => e.type === 'left';
/** Whether the value is on the right. */
export const isRight = (e) => e.type === 'right';
/** Leaves the context: one function for each side. */
export const match = (cases) => (e) => e.type === 'left' ? cases.left(e.left) : cases.right(e.right);
/** Changes a right value and leaves a left one alone. */
export const map = (f) => (e) => e.type === 'right' ? right(f(e.right)) : e;
/** Changes a left value and leaves a right one alone. */
export const mapLeft = (f) => (e) => e.type === 'left' ? left(f(e.left)) : e;
/** Runs a next step on a right value. A left one skips it. */
export const flatMap = (f) => (e) => e.type === 'right' ? f(e.right) : e;
/** Applies a function on the right to a value on the right. When both are left, the function's is kept. */
export const apply = (e) => (ef) => ef.type === 'right' ? map(ef.right)(e) : ef;
/** Turns left into right and right into left. */
export const swap = (e) => e.type === 'left' ? right(e.left) : left(e.right);
/** The monad of either, for a fixed left side. */
export const monad = () => ({ pure: right, map, apply, flatMap });
