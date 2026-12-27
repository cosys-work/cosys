/**
 * Small-set generators for records and logs, shared by this package's tests and by anyone writing
 * laws over their own concepts: three authors, two entities, four stamps, so ties and repeats are
 * common.
 *
 * @module
 */
import { PenLog } from './log.js';
import { gen } from './laws.js';
export const AUTHORS = ['ana', 'bina', 'chandra'];
export const ENTITIES = ['e1', 'e2'];
export const STAMPS = [1, 2, 3, 4];
/** A record of `concept` with a body from `body`, its id made from its fields so equal fields give one id. */
export const recordGen = (concept, body) => (r) => {
    const author = gen.pick(AUTHORS)(r);
    const entity = gen.pick(ENTITIES)(r);
    const stamp = gen.pick(STAMPS)(r);
    const b = body(r);
    return {
        id: `${concept}/${author}/${entity}/${stamp}/${JSON.stringify(b)}`,
        concept,
        author,
        stamp,
        entity,
        refs: [],
        body: b,
    };
};
/** A log of up to `max` records drawn from `g` (records with one id are one record). */
export const logGen = (g, max = 8) => (r) => PenLog.of(gen.array(g, max)(r));
