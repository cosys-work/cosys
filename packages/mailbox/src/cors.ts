/**
 * Which web pages may call the service from a browser: the origins the host names, and no other.
 *
 * @module
 */

/**
 * The headers for a response to `origin`, or none that allow it when it is not on the list. `Vary:
 * Origin` goes on every response, so a cache never hands one origin's answer to another.
 */
export function corsHeaders(
  origin: string | undefined,
  allowed: readonly string[],
): Record<string, string> {
  if (typeof origin !== 'string' || !allowed.includes(origin)) return { vary: 'Origin' };
  return {
    vary: 'Origin',
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-max-age': '600',
  };
}
