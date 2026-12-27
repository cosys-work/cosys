/**
 * Which web pages may call the service from a browser: the origins the host names, and no other.
 *
 * @module
 */
/**
 * The headers for a response to `origin`, or none that allow it when it is not on the list. `Vary:
 * Origin` goes on every response, so a cache never hands one origin's answer to another.
 */
export declare function corsHeaders(origin: string | undefined, allowed: readonly string[]): Record<string, string>;
