/**
 * What a backend is: two verbs. `append` adds records and `scan` reads them back; there is no verb
 * that changes or removes one, so a backend cannot leave the monotone side by itself. Every
 * decision (what a read means, what waits for a commitment, who may ask) is made above it.
 *
 * `storeLaws` in `@cosys/prismql/testing` states what a backend owes, and any backend runs it.
 *
 * @module
 */
import { PenLog } from '@cosys/meta';
import { canonicalJson } from './json.js';
/** The store itself, of whichever of the two was given. */
export const storeOf = (x) => ('store' in x ? x.store : x);
/** The scan as a test on one record: what every backend's answer is compared with. */
export const inScan = (s, r) => (s.concepts === undefined || s.concepts.includes(r.concept)) &&
    (s.entities === undefined || s.entities.includes(r.entity)) &&
    (s.ids === undefined || s.ids.includes(r.id)) &&
    (s.targets === undefined || r.refs.some((x) => s.targets?.includes(x.target)));
/** A store in memory: a pen log and nothing else. */
export function memoryStore() {
    let log = PenLog.empty();
    let changes = 0;
    let added = [];
    const watchers = new Set();
    return {
        onChange: (changed) => {
            watchers.add(changed);
            return () => void watchers.delete(changed);
        },
        mark: async () => String(changes),
        addedSince: async (mark) => added.slice(Number(mark)),
        append: async (records) => {
            // Kept as its own copy with sorted keys: one content is one record, however it was spelled.
            const own = records.map((r) => JSON.parse(canonicalJson(r)));
            log = log.appendAll(own);
            added = [...added, ...own];
            changes = added.length;
            for (const changed of watchers)
                changed();
        },
        scan: async (s) => log.records().filter((r) => inScan(s, r)),
    };
}
