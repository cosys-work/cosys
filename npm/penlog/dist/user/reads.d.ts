/**
 * The tables of versions of a whole schema, read through the libraries that the program hands over where it sets this up.
 * What was not handed over is not there, in the types too. PenLog never looks for an installed package.
 *
 * @module
 */
import type { Field, Model, Schema } from '@cosys/prismql';
import type { Log } from '../kernel/log.js';
import type { SealedLog } from '../kernel/sealed.js';
import { type RowRunner, type VersionedTable } from './versioned.js';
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
    readonly [K in keyof O]: NonNullable<(O[K] & {
        readonly schema: S;
    })['gives']>;
};
/** The name of a table or a column for a name in a schema: `bloodPressure` is `blood_pressure`. */
export declare const columnName: (name: string) => string;
/** A field, or a relation of kind `one`, as a column. `key` is its name in a program. */
export interface ModelColumn {
    readonly key: string;
    readonly name: string;
    readonly field: Field;
    readonly path: string;
}
/** The columns of a concept: its fields, and for each relation of kind `one` the id of the record it names, as `personId`. */
export declare function columnsOf(m: Model): ModelColumn[];
/** A table of versions for each concept of a schema. Its unique fields and the records it names are found by an index. */
export declare function tablesOf(schema: Schema): Record<string, VersionedTable>;
/** The tables of a schema, kept up with a log, and what each library that was handed over gives to read them. */
export type VersionedReads<S extends Schema, O extends Readonly<Record<string, Offer>>> = Offered<S, O> & {
    /** Takes in what the log was brought: once at the start, and after every write. */
    follow(): Promise<void>;
};
/**
 * Makes the tables of versions of a schema, to be read through the libraries in `offers`. They are only read: a record is changed by
 * appending a version to the log.
 */
export declare function versionedReads<const S extends Schema, const O extends Readonly<Record<string, Offer>> & {
    readonly follow?: never;
}>(o: {
    readonly log: Log | SealedLog;
    readonly run: RowRunner;
    readonly schema: S;
    readonly offers: O;
}): VersionedReads<S, O>;
