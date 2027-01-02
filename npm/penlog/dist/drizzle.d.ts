/**
 * Drizzle over the tables of versions, for a program that hands Drizzle over. Nothing of Drizzle is loaded here: only its
 * types are named, and its functions are those that the program gives.
 *
 * @module
 */
import type { Field, Model, Schema } from '@cosys/prismql';
import type { $Type, BuildColumns, NotNull } from 'drizzle-orm';
import type { SQLiteBooleanBuilderInitial, SQLiteColumnBuilderBase, SQLiteIntegerBuilderInitial, SQLiteRealBuilderInitial, SQLiteTableWithColumns, SQLiteTextBuilderInitial, SQLiteViewWithSelection } from 'drizzle-orm/sqlite-core';
import { type Offer } from './user/reads.js';
/** What is taken of `drizzle-orm/sqlite-core`: `import * as sqlite` and give it whole. */
export type DrizzleSqlite = Pick<typeof import('drizzle-orm/sqlite-core'), 'integer' | 'real' | 'sqliteTable' | 'sqliteView' | 'text'>;
type TextColumn = SQLiteTextBuilderInitial<'', [string, ...string[]], undefined>;
type BuilderOf<F extends Field> = F extends {
    type: 'number';
} ? SQLiteRealBuilderInitial<''> : F extends {
    type: 'boolean';
} ? SQLiteBooleanBuilderInitial<''> : F extends {
    oneOf: readonly (infer U)[];
} ? $Type<TextColumn, U> : TextColumn;
type OnesOf<M extends Model> = {
    [K in keyof M['relations']]: M['relations'][K] extends {
        kind: 'one';
    } ? K : never;
}[keyof M['relations']];
type BuildersOf<M extends Model> = {
    id: NotNull<TextColumn>;
    entity: NotNull<TextColumn>;
    author: NotNull<TextColumn>;
    stamp: NotNull<SQLiteIntegerBuilderInitial<''>>;
    replacedAt: SQLiteIntegerBuilderInitial<''>;
    doubted: NotNull<SQLiteBooleanBuilderInitial<''>>;
} & {
    -readonly [K in keyof M['fields']]: M['fields'][K] extends {
        optional: true;
    } ? BuilderOf<M['fields'][K]> : NotNull<BuilderOf<M['fields'][K]>>;
} & {
    [K in OnesOf<M> & string as `${K}Id`]: TextColumn;
};
type Built<M extends Model> = {
    [K in keyof BuildersOf<M>]: Extract<BuildersOf<M>[K], SQLiteColumnBuilderBase>;
};
/** `columnName`, for the types: a join gives its rows by the names of the tables. */
type TableName<N extends string> = N extends `${infer C}${infer Rest}` ? `${C extends Lowercase<C> ? C : `_${Lowercase<C>}`}${TableName<Rest>}` : '';
/** Drizzle's tables for a schema: `visit` has the versions in force, and `visitVersions` all of them. */
export type DrizzleTables<S extends Schema> = {
    readonly [N in keyof S & string]: SQLiteViewWithSelection<TableName<N>, true, BuildColumns<TableName<N>, Built<S[N]>, 'sqlite'>>;
} & {
    readonly [N in keyof S & string as `${N}Versions`]: SQLiteTableWithColumns<{
        name: `${TableName<N>}_versions`;
        schema: undefined;
        columns: BuildColumns<`${TableName<N>}_versions`, Built<S[N]>, 'sqlite'>;
        dialect: 'sqlite';
    }>;
};
/** What `drizzleWith` gives. */
export interface DrizzleOffer extends Offer {
    readonly gives?: this['schema'] extends infer S extends Schema ? DrizzleTables<S> : never;
}
/** Offers Drizzle, with the functions of the program's own copy of it: `offers: { drizzle: drizzleWith(sqlite) }`. */
export declare function drizzleWith(kit: DrizzleSqlite): DrizzleOffer;
export {};
