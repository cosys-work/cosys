/**
 * The foreign face of a bridge (ADR-22 §1): whatever a protocol needs it to be, an HTTP endpoint
 * a lab posts to, a folder a lab's export lands in, a poller of an export URL. An inbox
 * authenticates what arrives the foreign way and yields it as **untrusted input**: nothing it
 * yields is believed until a codec has read it and the bridge has signed what the codec made.
 *
 * @module
 */
/** An inbox over a fixed list, for tests and for a one-off import run by hand. */
export function listInbox(items) {
    let waiting = [...items];
    const settled = [];
    return {
        settled,
        async take() {
            const taken = waiting;
            waiting = [];
            return taken;
        },
        async settle(item, outcome, reason) {
            settled.push(reason === undefined ? { key: item.key, outcome } : { key: item.key, outcome, reason });
        },
    };
}
