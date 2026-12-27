import { dialTarget } from '../iroh.js';
/** How long a peer that did not answer at its known addresses is dialled through the relay only. */
export const KNOWN_QUIET_MS = 5 * 60 * 1000;
/**
 * A dialler that tries known addresses first. `known` reads the book, `relayed` the target through
 * the relay; `failed` is called by whoever dialled when a known target did not answer, and keeps
 * that peer quiet for `quietMs`.
 */
export function knownFirst(options) {
    const now = options.now ?? Date.now;
    const quietMs = options.quietMs ?? KNOWN_QUIET_MS;
    const quietUntil = options.quiet ?? new Map();
    const dialledKnown = new Set();
    return {
        async target(peer) {
            dialledKnown.delete(peer);
            if ((quietUntil.get(peer) ?? 0) <= now()) {
                const held = await options.known(peer);
                if (held !== null && held.addresses.length > 0) {
                    dialledKnown.add(peer);
                    return dialTarget(held.endpointId, held.addresses);
                }
            }
            return options.relayed(peer);
        },
        failed(peer) {
            if (!dialledKnown.has(peer))
                return false;
            dialledKnown.delete(peer);
            quietUntil.set(peer, now() + quietMs);
            return true;
        },
    };
}
