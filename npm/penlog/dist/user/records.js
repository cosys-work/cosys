/**
 * The records of one kind, written and read with the types of its schema: what a screen needs, by the names people expect.
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { among, rowsIn, settled } from './answer.js';
import { heads, versions } from './modes.js';
const inOrder = (a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1);
/**
 * The records of a kind in a log that was opened with it (`kindsOf`). The door read each body with the kind's schema, so
 * none is checked again. A kind with `delete` is read through `@cosys/prismql`, which knows what was ended.
 */
export function records(log, kind) {
    const { concept } = kind;
    if (kind.delete)
        throw new PenError(`${concept} has records that end others, which records() would show: read it with @cosys/prismql`);
    const typed = (found) => [...found].sort(inOrder);
    const opened = (parts) => typed([...rowsIn(parts)].map(([tile, at]) => tile.record(at)));
    /** Reads again when the log moved on meanwhile, so that an answer is of one point. */
    const atOnePoint = async (read) => {
        for (;;) {
            const [point, { era }] = [await log.point(), log];
            const found = await read();
            if ((await log.point()) === point && log.era === era)
                return { found, point, era };
        }
    };
    const latest = async (entity) => {
        const { found, point } = await atOnePoint(() => heads(log, { concept, entity }));
        const all = typed(found.value).reverse();
        return { ...found, value: all[0] ?? null, others: all.slice(1), point };
    };
    const addAll = (ds) => log.append(ds.map(kind.draft));
    const add = async (d) => (await addAll([d]))[0];
    return {
        add,
        addAll,
        latest,
        replace: async (d) => {
            const { value } = await heads(log, { concept, entity: d.entity });
            const old = value.map((r) => ({ role: 'supersedes', target: r.id }));
            return add({ ...d, refs: [...(d.refs ?? []), ...old] });
        },
        all: async (f = {}) => {
            const parts = await among(log, concept, f);
            return settled(opened(parts), parts);
        },
        history: async (entity) => {
            const found = await versions(log, { concept, entity });
            return { ...found, value: typed(found.value) };
        },
        watch: (next, o = {}) => {
            const shown = new Set();
            const tiles = new Set();
            let era = null;
            let stopped = false;
            let asked = 0;
            let last = Promise.resolve();
            const only = (found) => o.entity === undefined ? found : found.filter((r) => r.entity === o.entity);
            const step = async (first) => {
                const came = [];
                const { found, point, era: now, } = await atOnePoint(async () => {
                    came.length = 0;
                    // What could be read has changed, so everything is looked at again.
                    if (log.era !== era)
                        return opened(await log.parts([concept]));
                    const ids = [];
                    for await (const { tile, rows } of log.unread(tiles, [concept])) {
                        came.push(tile.id);
                        for (const at of rows)
                            if (!shown.has(tile.ids[at]))
                                ids.push(tile.ids[at]);
                    }
                    return ids.length > 0 ? opened(await log.partsOf(ids)) : [];
                });
                if (stopped)
                    return;
                const all = only(found);
                const fresh = all.filter((r) => !shown.has(r.id));
                const held = new Set(all.map((r) => r.id));
                const hidden = now === era ? [] : [...shown].filter((id) => !held.has(id)).sort();
                for (const id of hidden)
                    shown.delete(id);
                for (const r of fresh)
                    shown.add(r.id);
                for (const id of came)
                    tiles.add(id);
                era = now;
                if (first || fresh.length + hidden.length > 0)
                    next({ shown: fresh, hidden, point });
            };
            const ask = () => {
                const mine = ++asked;
                last = last.then(async () => {
                    // Several changes at once are told as one.
                    if (stopped || (mine !== asked && mine !== 1))
                        return;
                    try {
                        await step(era === null);
                    }
                    catch (e) {
                        o.failed?.(e);
                    }
                });
            };
            const stop = log.onChange(ask);
            ask();
            return () => {
                stopped = true;
                stop();
            };
        },
    };
}
