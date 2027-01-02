/**
 * How a record becomes rows. Whether a number lies alone in its record or in a stretch of a
 * thousand is PenLog's to choose, so a question names a view and never the stored form. The rows of a view depend on one
 * record alone, so more records give more rows and take none back.
 *
 * | `each` | A row is | Paths it gives besides the record's own |
 * | --- | --- | --- |
 * | none | a record | |
 * | `points` | one number at one time | `@at`, `@value`, `@place` |
 * | `cells` | one cell of an array | `@at.<axis>` for each axis, `@value`, `@place` |
 * | `links` | one ref | `@role`, `@target` |
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { proposed } from '../kernel/lookup.js';
import { blockCells, isBlock } from './blocks.js';
import { eachNumber } from './series.js';
import { cellsOf } from './shape.js';
import { sparseAt } from './sparse.js';
import { shown } from './table.js';
const kept = new WeakMap();
const nameOf = (each) => JSON.stringify(each ?? null);
/**
 * Makes the rows of tiles whose blocks lie in pieces, so that they are at hand after. All of a block is read. It throws when
 * a piece is not here, since a view cannot say which cells it leaves out.
 */
export async function brought(parts, each, pieces = []) {
    if (each?.kind !== 'cells')
        return;
    for (const { tile } of parts) {
        if (kept.get(tile)?.has(nameOf(each)))
            continue;
        const opened = new Map();
        for (let at = 0; at < tile.count; at++) {
            const block = tile.value(each.cells, at);
            if (isBlock(block))
                opened.set(at, (await blockCells(pieces, block)).data);
        }
        rowsOfEach(tile, each, opened);
    }
}
export function rowsOfEach(tile, each, opened) {
    let byView = kept.get(tile);
    if (!byView)
        kept.set(tile, (byView = new Map()));
    const key = nameOf(each);
    let rows = byView.get(key);
    if (!rows)
        byView.set(key, (rows = made(tile, each, opened)));
    return rows;
}
/** What a path gives of a record as a whole. */
function ofRecord(tile, path, at) {
    if (!path.startsWith('@ref.'))
        return tile.value(path, at);
    const found = tile.refs(at).filter((x) => x.role === path.slice(5));
    return found.length === 1 ? found[0]?.target : null;
}
function made(tile, each, opened = new Map()) {
    const { count } = tile;
    if (!each)
        return {
            count,
            ends: Uint32Array.from({ length: count }, (_, i) => i + 1),
            cell: ({ path, type }) => (row) => shown(ofRecord(tile, path, row), type),
        };
    const of = [];
    const ends = new Uint32Array(count);
    const own = new Map();
    const put = (path, value) => {
        const all = own.get(path);
        if (all)
            all.push(value);
        else
            own.set(path, [value]);
    };
    for (let at = 0; at < count; at++) {
        if (each.kind === 'links')
            for (const { role, target } of tile.refs(at)) {
                of.push(at);
                put('@role', role);
                put('@target', target);
            }
        else if (each.kind === 'points')
            eachNumber(tile, at, each, (time, value, place) => {
                of.push(at);
                put('@at', time);
                put('@value', value);
                put('@place', place ?? 0);
            });
        else
            eachCell(tile, at, each, opened, of, put);
        ends[at] = of.length;
    }
    const names = new Set(each.kind === 'links'
        ? ['@role', '@target']
        : each.kind === 'points'
            ? ['@at', '@value', '@place']
            : ['@value', '@place', ...each.axes.map((x) => `@at.${x.path}`)]);
    return {
        count: of.length,
        ends,
        cell: ({ path, type }) => {
            const all = own.get(path);
            if (names.has(path))
                return (row) => shown(all?.[row], type);
            // A record that gives many rows is looked at once.
            let last = -1;
            let value = null;
            return (row) => {
                const at = of[row];
                if (at !== last)
                    [last, value] = [at, shown(ofRecord(tile, path, at), type)];
                return value;
            };
        },
    };
}
function eachCell(tile, at, { axes, cells: path }, opened, of, put) {
    const start = axes.map((x) => tile.value(x.path, at));
    if (!start.every((x) => Number.isSafeInteger(x)))
        return;
    const sizes = axes.map((x) => x.size);
    const cell = (place, value) => {
        // Whoever wrote the block did not know this one.
        if (Number.isNaN(value))
            return;
        of.push(at);
        put('@value', value);
        put('@place', place);
        let left = place;
        for (let a = axes.length - 1; a >= 0; a--) {
            const { path: axis, size } = axes[a];
            put(`@at.${axis}`, start[a] + (left % size));
            left = Math.floor(left / size);
        }
    };
    const few = sparseAt(tile, path, at, sizes);
    if (few && few.rest === undefined) {
        for (let i = 0; i < few.at.length; i++)
            cell(few.at[i], few.v[i]);
        return;
    }
    let cells = tile.cells(path, at);
    if (few) {
        if (cellsOf(sizes) > MOST_ROWS)
            throw new PenError(`the block of ${tile.ids[at]} says what all its cells are, and they are too many for rows`);
        cells = few.inside(start, start.map((s, i) => [s, s + sizes[i]]));
    }
    else if (!cells) {
        const block = tile.value(path, at);
        if (!isBlock(block))
            return;
        if (!opened.has(at))
            throw new PenError(`the block of ${tile.ids[at]} lies in pieces, and nothing says where those are`);
        if (block.shape.join() !== sizes.join())
            return;
        cells = opened.get(at);
    }
    if (cells.length !== cellsOf(sizes))
        return;
    for (let i = 0; i < cells.length; i++)
        cell(i, cells[i]);
}
/** A sparse block can stand for more cells than any memory holds. */
const MOST_ROWS = 1 << 24;
/** The rows these records give, in the columns asked for. */
export function rowsOf(part, columns, each) {
    const all = rowsOfEach(part.tile, each);
    let byColumns = cells.get(all);
    if (!byColumns)
        cells.set(all, (byColumns = new Map()));
    const key = JSON.stringify(columns.map((c) => [c.path, c.type]));
    let found = byColumns.get(key);
    if (!found) {
        const show = columns.map((c) => all.cell(c));
        found = Array.from({ length: all.count }, (_, row) => show.map((f) => f(row)));
        byColumns.set(key, found);
    }
    if (part.rows.length === part.tile.count)
        return found;
    return placesIn(all, part.rows).map((row) => found[row]);
}
const cells = new WeakMap();
/** Whether a redaction leaves what this path shows: the record's own fields, but for its entity. */
export const isKept = (path, each) => path.startsWith('@') &&
    path !== '@entity' &&
    // How many numbers a redacted record held is not known, so neither is how many rows it gave.
    (each === undefined || each.kind === 'links');
/** The bounds on a path of the record that follow from bounds on a column, or `null` when none do. */
export function boundsOn(path, each, range) {
    const [low, high] = range;
    if (each?.kind === 'points' && path === '@at')
        // A stretch ends at its stamp, and may have begun long before.
        return ['@stamp', [low, each.step === undefined ? high : null]];
    if (each?.kind === 'cells' && path.startsWith('@at.')) {
        const axis = each.axes.find((x) => `@at.${x.path}` === path);
        return axis ? [axis.path, [low === null ? null : low - axis.size + 1, high]] : null;
    }
    return !path.startsWith('@') || path === '@stamp' ? [path, range] : null;
}
/** The rows of these records, by their place among all rows of the tile. */
export function placesIn({ ends }, records) {
    const out = [];
    for (const at of records)
        for (let i = at === 0 ? 0 : ends[at - 1]; i < ends[at]; i++)
            out.push(i);
    return out;
}
/**
 * A log with views as concepts of their own, for PrismQL and all it is asked in, such as Prisma's and Drizzle's JSON. Each
 * row is a record that can only be read: `level-point@1` in a schema has the columns of the view of that name as its fields.
 * It has the author, stamp and entity of the record it comes from, which its `made-from` ref names, and that record's id with the
 * view's name and the row's place after it. The rest is the log's own.
 */
export function withViews(log, views, 
/** Where the pieces of large blocks are looked for. */
pieces) {
    const { store } = log;
    const latest = Object.keys(views).find((n) => views[n]?.frontier);
    // Its rows are taken back by a later version, and nothing in a row says so.
    if (latest !== undefined)
        throw new PenError(`${latest} shows latest versions only, and cannot be a concept`);
    const merged = Object.keys(views).find((n) => views[n]?.merged !== undefined);
    if (merged !== undefined)
        throw new PenError(`${merged} shows what records come to, and cannot be a concept`);
    return {
        ...(store.signs && { signs: store.signs }),
        ...(store.mark && { mark: store.mark }),
        ...(store.onLost && { onLost: store.onLost }),
        ...(store.onChange && { onChange: store.onChange }),
        // What came since is not told: a new record gives new rows of the views.
        append: async (records) => {
            const made = records.find((r) => Object.hasOwn(views, r.concept));
            if (made)
                throw new PenError(`${made.concept} is a view, which is read and not written`);
            return store.append(records);
        },
        scan: async (s) => {
            const names = (s.concepts ?? Object.keys(views)).filter((c) => Object.hasOwn(views, c));
            const others = s.concepts?.filter((c) => !Object.hasOwn(views, c));
            const out = others?.length === 0 ? [] : await store.scan({ ...s, ...(others && { concepts: others }) });
            // Which records could give the rows, where the ids of rows say so.
            const from = s.ids?.map((id) => id.replace(/#[^#]*#\d+$/, '')) ?? s.targets;
            for (const name of new Set(names)) {
                const view = views[name];
                const parts = from
                    ? (await log.partsOf([...new Set(from)])).filter((p) => p.tile.concept === view.concept)
                    : ((s.entities && (await log.partsAbout?.(view.concept, s.entities))) ??
                        (await log.parts([view.concept])));
                await brought(parts, view.each, pieces);
                const about = from || !s.entities ? null : new Set(s.entities);
                for (const part of parts) {
                    const { tile } = part;
                    const rows = proposed(part, [], about);
                    const all = rowsOfEach(tile, view.each);
                    const cells = Object.entries(view.columns).map(([n, c]) => [n, all.cell(c)]);
                    for (const at of rows)
                        for (const [place, row] of placesIn(all, [at]).entries()) {
                            const body = Object.fromEntries(cells.flatMap(([n, cell]) => {
                                const v = cell(row);
                                return v === null ? [] : [[n, v]];
                            }));
                            const id = tile.ids[at];
                            const r = {
                                id: `${id}#${name}#${place}`,
                                concept: name,
                                author: tile.authors[at],
                                stamp: tile.stamps[at],
                                entity: tile.entities[at],
                                refs: [{ role: 'made-from', target: id }],
                                body,
                            };
                            if (asked(s, r))
                                out.push(r);
                        }
                }
            }
            return out;
        },
    };
}
const asked = (s, r) => (!s.entities || s.entities.includes(r.entity)) &&
    (!s.ids || s.ids.includes(r.id)) &&
    (!s.targets || r.refs.some((x) => s.targets?.includes(x.target)));
