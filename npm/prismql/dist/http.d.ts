/**
 * The operations over HTTP, as one function from a `Request` to a `Response`, which Node 20, Deno,
 * Bun, workers and Hono all take. It adds no rule of its own: who may do what, and what waits for a
 * commitment, are the engine's.
 *
 * @module
 */
import type { Engine, Outcome } from './engine.js';
import type { Schema } from './schema.js';
/** How requests over HTTP are told apart, and their limits. */
export interface HttpOptions {
    /**
     * The key this request speaks for, once its proof is checked (a session, a signed header), or
     * `null` for a caller who gave none. The engine judges what that key may do.
     */
    readonly keyOf: (request: Request) => Promise<string | null> | string | null;
    /** The path the operations sit under, such as `/api`. None by default. */
    readonly base?: string;
    /** The longest body read, in bytes. One mebibyte by default. */
    readonly maxBytes?: number;
}
/** The status an outcome travels under. The body is the outcome itself, whatever the status. */
export declare function statusOf(o: Outcome): number;
/** Serves the engine's operations: `POST {base}/{concept}/{operation}` with the arguments as JSON. */
export declare function httpHandler<S extends Schema>(engine: Engine<S>, options: HttpOptions): (request: Request) => Promise<Response>;
