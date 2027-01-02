/**
 * What the records of each entity come to, as the rows of a table for SQL.
 *
 * @module
 */
import { parseArchetype, PenError } from '@cosys/meta';
import { carriesOn, inAnyOrder, mergedBy, misfit } from '../kernel/archetypes.js';
import { valueAt } from '../kernel/tile.js';
import { shown } from './table.js';
/** Refuses a table of merged values that says what such a table cannot. */
export function mergedFits(name, { merged, frontier, each, columns }) {
    if (merged === undefined)
        return;
    const wrong = (why) => {
        throw new PenError(`${name} holds what records come to, ${why}`);
    };
    if (frontier !== undefined)
        wrong('and so has no frontier');
    if (each !== undefined)
        wrong('and so has no each');
    if (parseArchetype(merged)._tag === 'versioned')
        wrong('which with versions is the latest: give it a frontier and no archetype');
    const own = Object.values(columns).find((c) => c.path.startsWith('@') && c.path !== '@entity');
    if (own)
        wrong(`and no one record, so it has no ${own.path}`);
}
const placed = (tile, at) => ({
    ...{ tile, at, stamp: tile.stamps[at], id: tile.ids[at] },
});
const before = (a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** Which rows of a tile were read: `null` for all. */
const readOf = ({ tile, rows }) => rows.length === tile.count ? null : rows;
const same = (a, b) => a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]));
/**
 * The rows of one table. Between two questions it keeps what each entity came to, and when records only came since, it merges those in where the
 * archetype allows it. It keeps the names of the tiles and not the tiles.
 */
export class Values {
    table;
    archetype;
    seen = new Map();
    by = new Map();
    rows = [];
    constructor(table) {
        this.table = table;
        this.archetype = parseArchetype(table.merged);
    }
    of(parts) {
        const now = new Map(parts.map((p) => [p.tile.id, readOf(p)]));
        const grew = [...this.seen].every(([id, rows]) => same(rows, now.get(id)));
        const fresh = grew ? parts.filter((p) => !this.seen.has(p.tile.id)) : parts;
        if (grew && fresh.length === 0)
            return this.rows;
        const by = grew ? this.by : new Map();
        // Until this is done nothing is kept, since records that cannot be merged end it half way.
        [this.seen, this.by] = [new Map(), new Map()];
        const came = new Map();
        for (const { tile, rows } of fresh)
            for (const at of rows) {
                const entity = tile.entities[at];
                const some = came.get(entity);
                if (some)
                    some.push(placed(tile, at));
                else
                    came.set(entity, [placed(tile, at)]);
            }
        const anew = new Set();
        for (const [entity, some] of came) {
            const had = by.get(entity);
            some.sort(before);
            const goesOn = !had ||
                (carriesOn(this.archetype) &&
                    (inAnyOrder(this.archetype) || before(had.last, some[0]) < 0));
            if (goesOn)
                by.set(entity, this.merge(entity, had, some));
            else
                anew.add(entity);
        }
        if (anew.size > 0) {
            const all = new Map([...anew].map((entity) => [entity, []]));
            for (const { tile, rows } of parts)
                for (const at of rows)
                    all.get(tile.entities[at])?.push(placed(tile, at));
            for (const [entity, some] of all)
                by.set(entity, this.merge(entity, undefined, some.sort(before)));
        }
        this.by = by;
        this.seen = now;
        this.rows = [...by.values()].map((x) => x.row);
        return this.rows;
    }
    merge(entity, had, some) {
        // A record can stand in two tiles, and counts once.
        const once = some.filter((x, i) => i === 0 || x.id !== some[i - 1]?.id);
        const bodies = once.map(({ tile, at }) => tile.body(at));
        // The table names the archetype and not the kind, so no door has held these bodies to it.
        for (const body of bodies) {
            const why = misfit(this.archetype, body);
            if (why !== null)
                throw new PenError(`${this.table.concept} cannot be merged so: ${why}`);
        }
        const value = mergedBy(this.archetype, had ? [had.value, ...bodies] : bodies);
        const row = Object.values(this.table.columns).map(({ path, type }) => shown(path === '@entity' ? entity : valueAt(value, path), type));
        const { stamp, id } = once.at(-1);
        const newest = { stamp, id };
        return { value, row, last: had && before(had.last, newest) > 0 ? had.last : newest };
    }
}
