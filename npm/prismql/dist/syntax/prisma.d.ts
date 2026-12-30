/**
 * Prisma's calls as JSON: `{ reading: { findMany: { … } } }`. PrismQL's own operations are Prisma's
 * already. What is added here is the rest of what Prisma lets one write for the same questions:
 * `findFirst` and `count`, `null`, `is` and `isNot`, a filter straight on a relation of kind `one`, and a
 * `select` inside a relation.
 *
 * @module
 */
import type { AggregateOf, Aggregated, Body, Column, Columns, Data, IfUpsert, Num, Marks as RowMarks, OrderedTests, Relations, Target, UniqueWhere, UpsertOf, Value } from '../client.js';
import { type ReadOptions, type Scalar } from '../request.js';
import { type Model, type Schema, type VersionedModel } from '../schema.js';
import { type Asked } from './shape.js';
type TestOf<V, Null> = V | Null | ({
    equals?: V | Null;
    not?: V | Null;
    in?: readonly V[];
    notIn?: readonly V[];
    isSet?: boolean;
} & OrderedTests<V>);
type NullOf<F> = F extends {
    optional: true;
} ? null : never;
/** A filter in Prisma's JSON, typed by the schema. */
export type PrismaWhere<S extends Schema, M extends Model> = {
    AND?: PrismaWhere<S, M> | readonly PrismaWhere<S, M>[];
    OR?: readonly PrismaWhere<S, M>[];
    NOT?: PrismaWhere<S, M> | readonly PrismaWhere<S, M>[];
} & {
    [K in keyof Columns]?: TestOf<Columns[K], never>;
} & {
    [K in keyof M['fields']]?: TestOf<Value<M['fields'][K]>, NullOf<M['fields'][K]>>;
} & {
    [K in keyof Relations<M>]?: Relations<M>[K] extends {
        kind: 'one';
    } ? null | {
        [Q in 'is' | 'isNot']?: PrismaWhere<S, Target<S, Relations<M>[K]>> | null;
    } | {
        [Q in 'some' | 'none' | 'every']?: PrismaWhere<S, Target<S, Relations<M>[K]>>;
    } | PrismaWhere<S, Target<S, Relations<M>[K]>> : {
        [Q in 'some' | 'none' | 'every']?: PrismaWhere<S, Target<S, Relations<M>[K]>>;
    };
};
type Nested<S extends Schema, M extends Model> = {
    [K in keyof Relations<M>]?: true | PrismaPart<S, Target<S, Relations<M>[K]>>;
};
/** What a row, or a related row, is asked to show. */
export interface PrismaPart<S extends Schema, M extends Model> {
    select?: {
        [K in Column<M>]?: true;
    } & Nested<S, M>;
    include?: Nested<S, M>;
}
type Order<M extends Model> = {
    [K in Column<M>]?: 'asc' | 'desc';
};
interface First<S extends Schema, M extends Model> extends ReadOptions, PrismaPart<S, M> {
    where?: PrismaWhere<S, M>;
    orderBy?: Order<M> | readonly Order<M>[];
}
interface Many<S extends Schema, M extends Model> extends First<S, M> {
    take?: number;
}
type Folds<S extends Schema, M extends Model> = Omit<AggregateOf<S, M>, 'where'> & {
    where?: PrismaWhere<S, M>;
};
/** One concept's operations, each with what it takes. */
export type PrismaCalls<S extends Schema, M extends Model> = {
    findMany?: Many<S, M>;
    findFirst?: First<S, M>;
    findUnique?: {
        where: UniqueWhere<M>;
        asHeld?: boolean;
    };
    count?: ReadOptions & {
        where?: PrismaWhere<S, M>;
    };
    aggregate?: Folds<S, M>;
    groupBy?: Folds<S, M> & {
        by: readonly Column<M>[];
    };
    create?: {
        data: {
            entity: string;
        } & Data<M>;
    };
} & (M extends VersionedModel ? {
    update?: {
        where: {
            id: string;
            alsoReplaces?: readonly string[];
        };
        data: Partial<Data<M>>;
    };
    /** `asHeld: true` goes here or in the options beside the query. */
    updateMany?: {
        where?: PrismaWhere<S, M>;
        data: Partial<Data<M>>;
        asHeld?: true;
    };
} : unknown) & IfUpsert<M, {
    upsert?: UpsertOf<M>;
}> & (M extends {
    delete: true;
} ? {
    delete?: {
        where: {
            id: string;
        };
    };
} : M extends {
    delete: string;
} ? {
    delete?: {
        where: {
            id: string;
        };
        request: string;
    };
} : unknown);
/** Prisma's JSON: one concept, one operation, its arguments. */
export type PrismaOf<S extends Schema> = {
    readonly [N in keyof S]?: PrismaCalls<S, S[N]>;
};
type Ones<A> = A extends object ? A : Record<never, never>;
type NestedRows<S extends Schema, M extends Model, I> = {
    [K in keyof I & keyof Relations<M>]: Relations<M>[K] extends {
        kind: 'one';
    } ? PrismaRow<S, Target<S, Relations<M>[K]>, I[K]> | null : PrismaRow<S, Target<S, Relations<M>[K]>, I[K]>[];
};
type Every<M extends Model> = Columns & Body<M>;
/** The row a call gives: every column, or those of its `select`, and the relations it names. */
export type PrismaRow<S extends Schema, M extends Model, A> = (Ones<A> extends {
    select: infer P;
} ? {
    id: string;
} & Pick<Every<M>, keyof P & keyof Every<M>> & NestedRows<S, M, P> : Every<M>) & RowMarks & (Ones<A> extends {
    include: infer I;
} ? NestedRows<S, M, I> : unknown);
/** What an operation answers. `O` holds the options given beside it. */
export type PrismaAnswer<S extends Schema, M extends Model, Op, A, O> = Op extends 'findMany' ? PrismaRow<S, M, A>[] : Op extends 'findFirst' ? PrismaRow<S, M, A> | null : Op extends 'findUnique' ? PrismaRow<S, M, unknown> | null : Op extends 'count' ? Num<A & O> : Op extends 'aggregate' ? Aggregated<A, O> : Op extends 'groupBy' ? ({
    by: Record<string, Scalar | null>;
} & Aggregated<A, O>)[] : Op extends 'delete' ? {
    id: string;
} : PrismaRow<S, M, unknown>;
/** The one key of an object and what it holds. */
export declare function only(path: string, x: unknown, what: string): [string, unknown];
/** Prisma's JSON as a PrismQL request. What it leaves as it is, `parseRequest` judges. */
export declare function prismaRequest(schema: Schema, json: unknown, options: ReadOptions): Asked;
export {};
