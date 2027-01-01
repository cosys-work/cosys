/**
 * Writing through a table. A row shows some of a record, and a change to the row is a new version of the
 * record: what the table shows as the reader set it, and all it does not show as it was. That is a lens, with
 * its laws: a row reads back as it was set, a row set to what it shows writes nothing, and of two changes the
 * last one stands. Here the change is a record that `supersedes` the old one, and the old one stays.
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
import { valueAt } from '../kernel/tile.js';
import { shown } from './table.js';
import { rowsOf } from './views.js';
const SUPERSEDES = 'supersedes';
/**
 * The record to append for a change to a row, or `null` when it changes nothing. A `SealedLog` takes it as it
 * is, and a `Log` once it has an id and an author. The door judges it like any other.
 *
 * It is a `PenError` when a later version of the row is held, when the row's content cannot be read, and when
 * the table cannot show what was set or hides something that would be lost.
 */
export async function edited(log, table, edit) {
    if (table.each)
        throw new PenError('a row is a part of a record, so it is not edited by itself');
    const part = await openIn(log, table, edit.id);
    const old = recordOf(part);
    const also = [...new Set(edit.also ?? [])].filter((id) => id !== edit.id).sort();
    for (const id of also)
        if (recordOf(await openIn(log, table, id)).entity !== old.entity)
            throw new PenError(`${id} is not a version of the same thing`);
    const replaced = [edit.id, ...also];
    const later = (await log.scan({ targets: replaced })).find((r) => r.refs.some((x) => x.role === SUPERSEDES && replaced.includes(x.target)));
    if (later)
        throw new PenError(`a later version is held: ${later.id}`);
    const body = structuredClone(old.body);
    const names = Object.keys(table.columns);
    const [cells = []] = rowsOf(part, Object.values(table.columns));
    const before = Object.fromEntries(names.map((n, i) => [n, cells[i] ?? null]));
    for (const [name, cell] of Object.entries(edit.set)) {
        const column = Object.hasOwn(table.columns, name) ? table.columns[name] : undefined;
        if (!column)
            throw new PenError(`no column is named ${name}`);
        if (before[name] === cell)
            continue;
        if (column.path.startsWith('@'))
            throw new PenError(`${name} is not in the record's body`);
        const was = valueAt(old.body, column.path);
        if (was !== undefined && was !== null && before[name] === null)
            throw new PenError(`${name} holds something that this table does not show`);
        place(body, column.path, valueOf(cell, was, name));
    }
    const after = rowOf(body, table);
    for (const name of names) {
        const want = Object.hasOwn(edit.set, name) ? edit.set[name] : before[name];
        if (!(name in after) || after[name] === want)
            continue;
        throw new PenError(`${name} would read ${JSON.stringify(after[name])}`);
    }
    if (also.length === 0 && canonicalJson(body) === canonicalJson(old.body))
        return null;
    return {
        concept: old.concept,
        entity: old.entity,
        stamp: edit.stamp,
        refs: [
            ...old.refs.filter((x) => x.role !== SUPERSEDES),
            ...replaced.map((target) => ({ role: SUPERSEDES, target })),
        ],
        body: body,
    };
}
async function openIn(log, table, id) {
    const [part] = (await log.partsOf([id])).filter((p) => p.tile.concept === table.concept);
    const at = part?.rows[0];
    if (!part || at === undefined)
        throw new PenError(`${id} is not in this table, or cannot be read`);
    return { tile: part.tile, rows: [at] };
}
const recordOf = ({ tile, rows }) => tile.record(rows[0]);
/** What the table shows of a body. The record's own columns are left out. */
const rowOf = (body, table) => Object.fromEntries(Object.entries(table.columns)
    .filter(([, c]) => !c.path.startsWith('@'))
    .map(([name, c]) => [name, shown(valueAt(body, c.path), c.type)]));
/** A text column shows a number or a list as JSON, and what is set there is read as JSON again. */
function valueOf(cell, was, name) {
    if (typeof cell !== 'string' || typeof was === 'string' || was === undefined || was === null)
        return cell;
    try {
        const value = JSON.parse(cell);
        if (typeof value === typeof was && Array.isArray(value) === Array.isArray(was))
            return value;
    }
    catch {
        // Said below.
    }
    throw new PenError(`${name} holds JSON, and what was set is not like it`);
}
function place(body, path, value) {
    const keys = path.split('.');
    let at = body;
    for (const [i, key] of keys.entries()) {
        if (typeof at !== 'object' || at === null || Array.isArray(at))
            throw new PenError(`there is no place for ${path}`);
        const last = i === keys.length - 1;
        if (last || !Object.hasOwn(at, key))
            Object.defineProperty(at, key, {
                value: last ? value : {},
                enumerable: true,
                configurable: true,
                writable: true,
            });
        at = at[key];
    }
}
