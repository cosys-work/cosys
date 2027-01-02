/**
 * The tables of versions of a whole schema, read through the libraries that the program hands over where it sets this up.
 * What was not handed over is not there, in the types too. PenLog never looks for an installed package.
 *
 * @module
 */

import { conceptKey } from '@cosys/meta';
import type { Field, Model, Schema } from '@cosys/prismql';

import type { Log } from '../kernel/log.ts';
import type { SealedLog } from '../kernel/sealed.ts';
import type { Column } from './table.ts';
import { VersionedTables, type RowRunner, type VersionedTable } from './versioned.ts';

/** A library that was handed over, and what it gives for a schema. `drizzleWith` of `@cosys/penlog/drizzle` makes one. */
export interface Offer {
  /** Only a type: the schema that `gives` is worked out for. */
  readonly schema?: unknown;
  /** Only a type: what the library gives for `schema`. */
  readonly gives?: unknown;
  for(schema: Schema): unknown;
}

/** What each library that was handed over gives for a schema, under the name it was handed over by. */
export type Offered<S extends Schema, O extends Readonly<Record<string, Offer>>> = {
  readonly [K in keyof O]: NonNullable<(O[K] & { readonly schema: S })['gives']>;
};

/** The name of a table or a column for a name in a schema: `bloodPressure` is `blood_pressure`. */
export const columnName = (name: string): string =>
  name.replace(/[A-Z]/g, (c, at) => `${at === 0 ? '' : '_'}${c.toLowerCase()}`);

/** A field, or a relation of kind `one`, as a column. `key` is its name in a program. */
export interface ModelColumn {
  readonly key: string;
  readonly name: string;
  readonly field: Field;
  readonly path: string;
}

/** The columns of a concept: its fields, and for each relation of kind `one` the id of the record it names, as `personId`. */
export function columnsOf(m: Model): ModelColumn[] {
  const fields = Object.entries(m.fields).map(([key, field]) => ({ key, field, path: key }));
  const named = Object.entries(m.relations ?? {}).flatMap(([name, r]) =>
    r.kind === 'one'
      ? [
          {
            key: `${name}Id`,
            field: { type: 'string', optional: true } as const,
            path: `@ref.${r.role}`,
          },
        ]
      : [],
  );
  const all = [...fields, ...named].map((c) => ({ ...c, name: columnName(c.key) }));
  const twice = all.find((c, i) => all.findIndex((x) => x.name === c.name) !== i);
  if (twice)
    throw new Error(`${conceptKey(m.concept)} has two columns ${twice.name}: rename a field`);
  return all;
}

const TYPES = { string: 'text', number: 'real', boolean: 'bool' } as const;

/** A table of versions for each concept of a schema. Its unique fields and the records it names are found by an index. */
export function tablesOf(schema: Schema): Record<string, VersionedTable> {
  const out: Record<string, VersionedTable> = {};
  for (const [key, m] of Object.entries(schema)) {
    const columns = columnsOf(m);
    const name = columnName(key);
    if (Object.hasOwn(out, name)) throw new Error(`two concepts have the table ${name}`);
    const request = typeof m.delete === 'string' ? schema[m.delete] : undefined;
    const found = [
      ...(m.unique ?? []).map(columnName),
      ...columns.flatMap((c) => (c.path.startsWith('@') ? [c.name] : [])),
    ];
    out[name] = {
      concept: conceptKey(m.concept),
      columns: Object.fromEntries(
        columns.map((c): [string, Column] => [c.name, { path: c.path, type: TYPES[c.field.type] }]),
      ),
      foundBy: found.map((c) => [c]),
      ...(request && { endedBy: conceptKey(request.concept) }),
    };
  }
  return out;
}

/** The tables of a schema, kept up with a log, and what each library that was handed over gives to read them. */
export type VersionedReads<S extends Schema, O extends Readonly<Record<string, Offer>>> = Offered<
  S,
  O
> & {
  /** Takes in what the log was brought: once at the start, and after every write. */
  follow(): Promise<void>;
};

/**
 * Makes the tables of versions of a schema, to be read through the libraries in `offers`. They are only read: a record is changed by
 * appending a version to the log.
 */
export function versionedReads<
  const S extends Schema,
  const O extends Readonly<Record<string, Offer>> & { readonly follow?: never },
>(o: {
  readonly log: Log | SealedLog;
  readonly run: RowRunner;
  readonly schema: S;
  readonly offers: O;
}): VersionedReads<S, O> {
  const tables = new VersionedTables({ log: o.log, run: o.run, tables: tablesOf(o.schema) });
  const given = Object.entries(o.offers as Readonly<Record<string, Offer>>).map(([name, offer]) => [
    name,
    offer.for(o.schema),
  ]);
  return { ...Object.fromEntries(given), follow: () => tables.follow() } as VersionedReads<S, O>;
}
