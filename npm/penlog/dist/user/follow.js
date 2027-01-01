/**
 * A question that is followed: each time, only what came since. An answer that only grows needs nothing
 * taken back, so a reader adds the new rows to those it has. Where every row comes from one row of each table,
 * those are the plan's answer over the new records of one table and what is held of the others, for each table in
 * turn. It is the plan itself that runs, over fewer rows.
 *
 * @module
 */
import { only } from './table.js';
/** A question that is asked again and again, and gives only what came since. `Sql.follow` makes one. */
export class Following {
    o;
    seen = null;
    last = Promise.resolve();
    /** @internal */
    constructor(o) {
        this.o = o;
    }
    /** The rows that came or moved since the last call, and all of them the first time. */
    next() {
        const mine = this.last.then(() => this.step());
        this.last = mine.catch(() => undefined);
        return mine;
    }
    async step() {
        const { o } = this;
        for (;;) {
            const epoch = o.epoch();
            const seen = this.seen?.epoch === epoch ? this.seen : null;
            // Rows of before a redaction are not kept a moment longer.
            if (!seen)
                this.seen = null;
            const held = await o.held();
            const fresh = new Map([...held].map(([name, parts]) => [name, unseen(name, parts, seen)]));
            const { rows, all, anew } = await this.answer(held, fresh, seen);
            if (epoch !== o.epoch())
                continue;
            const ids = new Map([...held.keys()].map((n) => [n, seen?.ids.get(n) ?? new Set()]));
            for (const [name, parts] of fresh)
                for (const { tile, rows: at } of parts)
                    for (const i of at)
                        ids.get(name)?.add(tile.ids[i]);
            const tiles = new Map([...held].map(([name, parts]) => [
                name,
                new Set(parts.filter((p) => p.rows.length === p.tile.count).map((p) => p.tile.id)),
            ]));
            this.seen = { epoch, ids, tiles, rows: all };
            return { anew, rows, keys: this.keys(), ...o.lost(held) };
        }
    }
    keys() {
        const { totals, columns } = this.o.verdict;
        return totals && columns.filter((_, i) => totals[i] === 'key').map((c) => c.name);
    }
    async answer(held, fresh, seen) {
        const { verdict, run } = this.o;
        const { linear, totals, columns } = verdict;
        const names = [...held.keys()].filter((n) => fresh.get(n).length > 0);
        if (seen && names.length === 0)
            return { rows: [], all: seen.rows, anew: false };
        if (seen && (linear || totals)) {
            const shares = [];
            for (const [i, name] of names.entries()) {
                // A pair of two new records is given once: with the first table's new ones, and not again.
                const parts = new Map(held);
                parts.set(name, fresh.get(name));
                for (const later of names.slice(i + 1))
                    parts.set(later, without(held.get(later) ?? [], fresh.get(later) ?? []));
                shares.push(await run(parts));
            }
            if (!totals)
                return { rows: shares.flat(), all: [], anew: false };
            const all = joined([seen.rows, ...shares], columns.map((c, i) => [c.name, totals[i]]));
            if (all)
                return { rows: added(seen.rows, all), all, anew: false };
        }
        const all = await run(held);
        const fixed = columns.every((c) => c.way === 'fixed');
        if (seen && (fixed || totals))
            return { rows: added(seen.rows, all), all, anew: false };
        return { rows: all, all: linear || !(fixed || totals) ? [] : all, anew: true };
    }
}
/**
 * Follows a settled reader of one concept, such as a series that is being recorded: it is given a log that
 * holds only the records it was not given before. `streamed(log, (fresh) => points(fresh, q))` gives the new
 * points each time.
 */
export function streamed(log, read) {
    let ids = new Set();
    let epoch = 0;
    let begun = -1;
    let last = Promise.resolve();
    log.onLost?.(() => void epoch++);
    const step = async () => {
        for (;;) {
            const now = epoch;
            const anew = begun !== now;
            const before = anew ? new Set() : ids;
            const given = new Set();
            const fresh = (parts) => parts
                .map((p) => only(p, (at) => !before.has(p.tile.ids[at])))
                .filter((p) => {
                for (const at of p.rows)
                    given.add(p.tile.ids[at]);
                return p.rows.length > 0 || p.closed !== undefined;
            });
            const found = await read({
                parts: async (...asked) => fresh(await log.parts(...asked)),
                partsOf: async (asked) => fresh(await log.partsOf(asked)),
                scan: async (s) => (await log.scan(s)).filter((r) => !before.has(r.id)),
            });
            if (epoch !== now)
                continue;
            for (const id of given)
                before.add(id);
            [ids, begun] = [before, now];
            return { ...found, anew };
        }
    };
    return {
        next: () => {
            const mine = last.then(step);
            last = mine.catch(() => undefined);
            return mine;
        },
    };
}
function unseen(name, parts, seen) {
    const [ids, tiles] = [seen?.ids.get(name), seen?.tiles.get(name)];
    if (!ids)
        return parts.filter((p) => p.rows.length > 0);
    return parts
        .filter((p) => !tiles?.has(p.tile.id))
        .map((p) => only(p, (at) => !ids.has(p.tile.ids[at])))
        .filter((p) => p.rows.length > 0);
}
function without(parts, those) {
    const byTile = new Map(those.map((p) => [p.tile, new Set(p.rows)]));
    return parts.map((p) => {
        const not = byTile.get(p.tile);
        return not ? only(p, (at) => !not.has(at)) : p;
    });
}
/** The rows of `all` that are not among those of before, each counted as often as it is there. */
function added(before, all) {
    const name = (row) => JSON.stringify(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)));
    const left = new Map();
    for (const row of before)
        left.set(name(row), (left.get(name(row)) ?? 0) + 1);
    return all.filter((row) => {
        const n = left.get(name(row)) ?? 0;
        if (n > 0)
            left.set(name(row), n - 1);
        return n === 0;
    });
}
/** Totals of some of the rows each, as one, or `null` where they have to be worked out from the rows. */
export function joined(shares, columns) {
    const groups = new Map();
    const keys = columns.filter(([, j]) => j === 'key').map(([n]) => n);
    for (const row of shares.flat()) {
        if (!columns.every(([n]) => Object.hasOwn(row, n)))
            return null;
        const key = JSON.stringify(keys.map((n) => row[n]));
        const whole = groups.get(key);
        if (!whole)
            groups.set(key, { ...row });
        for (const [n, j] of columns) {
            if (j === 'key')
                continue;
            const b = row[n];
            // The engine sorts text by its bytes, and this language does not.
            if (b !== null && typeof b !== 'number')
                return null;
            if (!whole || b === null)
                continue;
            const a = whole[n];
            whole[n] =
                a === null ? b : j === 'sum' ? a + b : j === 'max' ? Math.max(a, b) : Math.min(a, b);
        }
    }
    return [...groups.values()];
}
