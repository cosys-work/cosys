/**
 * The checks every reader of outside data here uses. Each throws a `RequestError` that names the part
 * refused.
 *
 * @module
 */
/** Thrown when a request is not in the language. `path` points at the part refused. */
export declare class RequestError extends Error {
    readonly path: string;
    readonly why: string;
    readonly name = "RequestError";
    constructor(path: string, why: string);
}
export type Obj = Record<string, unknown>;
export declare const fail: (path: string, why: string) => never;
export declare function object(path: string, x: unknown, allowed?: readonly string[]): Obj;
export declare function list(path: string, x: unknown): unknown[];
export declare function text(path: string, x: unknown): string;
