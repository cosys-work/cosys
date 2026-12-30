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
declare const OBSERVABLE: unique symbol;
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
export declare class Latest<T> implements PromiseLike<T>, AsyncIterable<T> {
    private readonly read;
    private readonly watch;
    /** Two answers with one text are the same to a subscriber. */
    private readonly textOf;
    private once;
    /** @param watch calls back after each change, and gives a function that stops it. */
    constructor(read: () => Promise<T>, watch: (changed: () => void) => () => void, 
    /** Two answers with one text are the same to a subscriber. */
    textOf?: (value: T) => string);
    then<A = T, B = never>(done?: ((value: T) => A | PromiseLike<A>) | null, failed?: ((why: unknown) => B | PromiseLike<B>) | null): Promise<A | B>;
    subscribe(to: Observer<T> | ((value: T) => void)): Subscription;
    [OBSERVABLE](): this;
    [Symbol.asyncIterator](): AsyncGenerator<T, void, undefined>;
}
export {};
