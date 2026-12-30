/**
 * Drizzle's queries as JSON. It is the one `db.query` takes (relational queries, version 2):
 * `{ reading: { findMany: { where: { glucose: { gte: 180 } }, with: { patient: true } } } }`. Beside it stand
 * the builder's `select`, `insert`, `$count`, `update`, and `delete` of one record by its id. An `update` by `id` alone replaces
 * that version. By any other filter it is `updateMany`, and an `insert` with `onConflictDoUpdate` is `upsert`.
 *
 * A filter means what it means in SQL: a comparison with a field that has no value is neither true
 * nor false, so `ne` and `NOT` pass over records without one.
 *
 * @module
 */
import type { Body, Column, Columns, Data, IfUpsert, Marks as RowMarks, Num, Numbers, Relations, Target, Value } from '../client.js';
import type { ManyOutcome, UpsertOutcome, WriteOutcome } from '../engine.js';
import { type ReadOptions } from '../request.js';
import { type Model, type Schema, type VersionedModel } from '../schema.js';
import { type Asked } from './shape.js';
type FieldTests<V> = {
    eq?: V;
    ne?: V;
    in?: readonly V[];
    notIn?: readonly V[];
    isNull?: true;
    isNotNull?: true;
    AND?: readonly (V | FieldTests<V>)[];
    OR?: readonly (V | FieldTests<V>)[];
    NOT?: V | FieldTests<V>;
} & (V extends string ? {
    [K in 'lt' | 'lte' | 'gt' | 'gte' | 'like' | 'notLike']?: string;
} : V extends number ? {
    [K in 'lt' | 'lte' | 'gt' | 'gte']?: number;
} : unknown);
/** A filter in Drizzle's JSON, typed by the schema. */
export type DrizzleWhere<S extends Schema, M extends Model> = {
    AND?: readonly DrizzleWhere<S, M>[];
    OR?: readonly DrizzleWhere<S, M>[];
    NOT?: DrizzleWhere<S, M>;
} & {
    [K in keyof Columns]?: Columns[K] | FieldTests<Columns[K]>;
} & {
    [K in keyof M['fields']]?: Value<M['fields'][K]> | FieldTests<Value<M['fields'][K]>>;
} & {
    [K in keyof Relations<M>]?: boolean | DrizzleWhere<S, Target<S, Relations<M>[K]>>;
};
/** What a row, or a related row, is asked to show. */
export interface DrizzlePart<S extends Schema, M extends Model> {
    columns?: {
        [K in Column<M>]?: boolean;
    };
    with?: {
        [K in keyof Relations<M>]?: true | DrizzlePart<S, Target<S, Relations<M>[K]>>;
    };
}
type Order<M extends Model> = {
    [K in Column<M>]?: 'asc' | 'desc';
};
interface First<S extends Schema, M extends Model> extends DrizzlePart<S, M> {
    where?: DrizzleWhere<S, M>;
    orderBy?: Order<M>;
}
interface Many<S extends Schema, M extends Model> extends First<S, M> {
    limit?: number;
}
/** What one name of `select({ … })` shows: a column, or a fold over the rows. */
type Shown<M extends Model> = Column<M> | {
    count: true;
} | {
    [F in 'sum' | 'avg' | 'min' | 'max']: {
        [K in F]: Numbers<M>;
    };
}['sum' | 'avg' | 'min' | 'max'];
interface Select<S extends Schema, M extends Model> {
    fields?: {
        [name: string]: Shown<M>;
    };
    where?: DrizzleWhere<S, M>;
    groupBy?: readonly Column<M>[];
    orderBy?: readonly Order<M>[];
    limit?: number;
}
type OneId = {
    id: string | {
        eq: string;
    };
};
/** One concept's queries, each with what it takes. */
export type DrizzleCalls<S extends Schema, M extends Model> = {
    findMany?: Many<S, M>;
    findFirst?: First<S, M>;
    select?: Select<S, M>;
    $count?: {
        where?: DrizzleWhere<S, M>;
    };
    insert?: {
        values: {
            entity: string;
        } & Data<M>;
    } & IfUpsert<M, {
        onConflictDoUpdate?: {
            target: 'entity';
            set: Partial<Data<M>>;
        };
    }>;
} & (M extends VersionedModel ? {
    update?: {
        set: Partial<Data<M>>;
        where: DrizzleWhere<S, M>;
    };
} : unknown) & (M extends {
    delete: true;
} ? {
    delete?: {
        where: OneId;
    };
} : M extends {
    delete: string;
} ? {
    delete?: {
        where: OneId;
        request: string;
    };
} : unknown);
/** A query in Drizzle's JSON, typed by the schema. */
export type DrizzleOf<S extends Schema> = {
    readonly [N in keyof S]?: DrizzleCalls<S, S[N]>;
};
type Asks<A> = A extends object ? A : Record<never, never>;
type Every<M extends Model> = Columns & Body<M>;
type TrueKeys<C> = {
    [K in keyof C]: C[K] extends true ? K : never;
}[keyof C];
type FalseKeys<C> = {
    [K in keyof C]: C[K] extends false ? K : never;
}[keyof C];
type Picked<M extends Model, C> = [TrueKeys<C>] extends [never] ? Omit<Every<M>, Exclude<FalseKeys<C>, 'id'>> : {
    id: string;
} & Pick<Every<M>, TrueKeys<C> & keyof Every<M>>;
/** The row a relational query gives: its `columns`, and the relations it names in `with`. */
export type DrizzleRow<S extends Schema, M extends Model, A> = (Asks<A> extends {
    columns: infer C;
} ? Picked<M, C> : Every<M>) & RowMarks & (Asks<A> extends {
    with: infer W;
} ? {
    [K in keyof W & keyof Relations<M>]: Relations<M>[K] extends {
        kind: 'one';
    } ? DrizzleRow<S, Target<S, Relations<M>[K]>, W[K]> | null : DrizzleRow<S, Target<S, Relations<M>[K]>, W[K]>[];
} : unknown);
type ColumnValue<M extends Model, K> = K extends keyof Columns ? Columns[K] : K extends keyof M['fields'] ? Value<M['fields'][K]> | (M['fields'][K] extends {
    optional: true;
} ? null : never) : never;
type Cell<M extends Model, F, O> = F extends {
    count: true;
} ? Num<O> : F extends string ? ColumnValue<M, F> : Num<O> | null;
export type DrizzleAnswer<S extends Schema, M extends Model, Op, A, O> = Op extends 'findMany' ? DrizzleRow<S, M, A>[] : Op extends 'findFirst' ? DrizzleRow<S, M, A> | null : Op extends '$count' ? Num<O> : Op extends 'select' ? (A extends {
    fields: infer F;
} ? {
    -readonly [K in keyof F]: Cell<M, F[K], O>;
} : DrizzleRow<S, M, unknown>)[] : Op extends 'delete' ? {
    id: string;
} : DrizzleRow<S, M, unknown>;
/** What a write answers. An `update` by one id, and an `insert` with nothing to update, add one record. */
export type DrizzleWrote<S extends Schema, M extends Model, Op, A> = Op extends 'update' ? A extends {
    where: infer W;
} ? [keyof W] extends ['id'] ? W extends OneId ? WriteOutcome<DrizzleRow<S, M, unknown>> : ManyOutcome : ManyOutcome : never : A extends {
    onConflictDoUpdate: object;
} ? UpsertOutcome<DrizzleRow<S, M, unknown>> : WriteOutcome<DrizzleRow<S, M, unknown>>;
/** Drizzle's JSON as a PrismQL request. What it leaves as it is, `parseRequest` judges. */
export declare function drizzleRequest(schema: Schema, json: unknown, options: ReadOptions): Asked;
export {};
