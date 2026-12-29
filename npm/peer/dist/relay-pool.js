import { sha256 } from './deps.js';
const LABEL = 'cosys-relay-pool/v1';
const encoder = new TextEncoder();
const MAX_WEIGHT = 16;
const MAX_RELAYS = 16;
/** Why a pool is refused, or null: a release with a bad pool is a bad release, not a smaller one. */
export function relayPoolProblem(pool) {
    if (pool.length > MAX_RELAYS)
        return `more than ${MAX_RELAYS} relays`;
    if (pool.length > 0 && !pool.some((relay) => relay.listen !== false))
        return 'no relay to listen at';
    if (pool.filter((relay) => relay.listen === false).length > 1)
        return 'two relays joining or leaving at once';
    const seen = new Set();
    for (const { url, weight = 1 } of pool) {
        if (url === '' || /\s/.test(url))
            return 'a relay with no usable address';
        if (seen.has(url))
            return 'a relay listed twice';
        seen.add(url);
        if (!Number.isInteger(weight) || weight < 1 || weight > MAX_WEIGHT)
            return `a weight outside 1 to ${MAX_WEIGHT}`;
    }
    return null;
}
/** The highest of `weight` draws, so a relay of weight two wins twice as often. Whole bytes only. */
function best(endpointId, { url, weight = 1 }) {
    let top = new Uint8Array(32);
    for (let draw = 0; draw < weight; draw++) {
        const hash = sha256(encoder.encode(`${LABEL}\n${endpointId}\n${url}\n${draw}`));
        if (compare(hash, top) > 0)
            top = new Uint8Array(hash);
    }
    return top;
}
function compare(a, b) {
    for (let i = 0; i < a.length; i++) {
        const difference = a[i] - b[i];
        if (difference !== 0)
            return difference;
    }
    return 0;
}
function first(count, endpointId, pool) {
    return pool
        .map((relay) => ({ url: relay.url, score: best(endpointId, relay) }))
        .sort((a, b) => compare(b.score, a.score) || (a.url < b.url ? -1 : 1))
        .slice(0, count)
        .map(({ url }) => url);
}
/** Where this device listens: its first relay, then the one it moves to while that is silent. */
export function poolHomes(pool, endpointId) {
    return first(2, endpointId, pool.filter((relay) => relay.listen !== false));
}
/**
 * The relays a dial to `endpointId` names, likeliest first: her first three of the whole list. Her two
 * homes are always among them, also when she holds the release before this one or after it, since one
 * relay at a time joins or leaves.
 */
export function poolDial(pool, endpointId) {
    return first(3, endpointId, pool);
}
