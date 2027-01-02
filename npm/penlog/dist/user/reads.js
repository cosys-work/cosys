/**
 * The tables of versions of a whole schema, read through the libraries that the program hands over where it sets this up.
 * What was not handed over is not there, in the types too. PenLog never looks for an installed package.
 *
 * @module
 */
import { conceptKey } from '@cosys/meta';
import { VersionedTables } from './versioned.js';
/** The name of a table or a column for a name in a schema: `bloodPressure` is `blood_pressure`. */
export const columnName = (name) => name.replace(/[A-Z]/g, (c, at) => `${at === 0 ? '' : '_'}${c.toLowerCase()}`);
/** The columns of a concept: its fields, and for each relation of kind `one` the id of the record it names, as `personId`. */
export function columnsOf(m) {
    const fields = Object.entries(m.fields).map(([key, field]) => ({ key, field, path: key }));
    const named = Object.entries(m.relations ?? {}).flatMap(([name, r]) => r.kind === 'one'
        ? [
            {
                key: `${name}Id`,
                field: { type: 'string', optional: true },
                path: `@ref.${r.role}`,
            },
        ]
        : []);
    const all = [...fields, ...named].map((c) => ({ ...c, name: columnName(c.key) }));
    const twice = all.find((c, i) => all.findIndex((x) => x.name === c.name) !== i);
    if (twice)
        throw new Error(`${conceptKey(m.concept)} has two columns ${twice.name}: rename a field`);
    return all;
}
const TYPES = { string: 'text', number: 'real', boolean: 'bool' };
/** A table of versions for each concept of a schema. Its unique fields and the records it names are found by an index. */
export function tablesOf(schema) {
    const out = {};
    for (const [key, m] of Object.entries(schema)) {
        const columns = columnsOf(m);
        const name = columnName(key);
        if (Object.hasOwn(out, name))
            throw new Error(`two concepts have the table ${name}`);
        const request = typeof m.delete === 'string' ? schema[m.delete] : undefined;
        const found = [
            ...(m.unique ?? []).map(columnName),
            ...columns.flatMap((c) => (c.path.startsWith('@') ? [c.name] : [])),
        ];
        out[name] = {
            concept: conceptKey(m.concept),
            columns: Object.fromEntries(columns.map((c) => [c.name, { path: c.path, type: TYPES[c.field.type] }])),
            foundBy: found.map((c) => [c]),
            ...(request && { endedBy: conceptKey(request.concept) }),
        };
    }
    return out;
}
/**
 * Makes the tables of versions of a schema, to be read through the libraries in `offers`. They are only read: a record is changed by
 * appending a version to the log.
 */
export function versionedReads(o) {
    const tables = new VersionedTables({ log: o.log, run: o.run, tables: tablesOf(o.schema) });
    const given = Object.entries(o.offers).map(([name, offer]) => [
        name,
        offer.for(o.schema),
    ]);
    return { ...Object.fromEntries(given), follow: () => tables.follow() };
}
