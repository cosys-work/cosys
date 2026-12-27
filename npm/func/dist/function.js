/** Gives back what it is given. */
export const identity = (a) => a;
/** A function that ignores its argument and always gives `a`. */
export const constant = (a) => () => a;
/** `compose(g, f)` is "g after f": it runs `f` first. */
export const compose = (g, f) => (a) => g(f(a));
/** Swaps the order in which a curried function takes its two arguments. */
export const flip = (f) => (b) => (a) => f(a)(b);
export function pipe(a, ...fs) {
    return fs.reduce((value, f) => f(value), a);
}
export function flow(...fs) {
    return (a) => fs.reduce((value, f) => f(value), a);
}
