/**
 * Prisma and Drizzle as typed syntax over one engine, each as its own JSON, held to the schema by the types and
 * again when it runs. What is run is a PrismQL request like any other, so access, commitments and
 * what an answer may claim do not depend on the syntax it was asked in. TypeQL is text, and is answered by
 * PenLog's engine (`typeql.ts`).
 *
 * @module
 */
import type { ManyOutcome, Outcome, ReadOutcome, UpsertOutcome, WriteOutcome } from '../engine.js';
import type { ReadOptions } from '../request.js';
import type { Schema } from '../schema.js';
import { type DrizzleAnswer, type DrizzleOf, type DrizzleWrote } from './drizzle.js';
import type { Misfit } from './fit.js';
import { type PrismaAnswer, type PrismaOf } from './prisma.js';
import type { Asked, No } from './shape.js';
export type { DrizzleOf, DrizzleWhere } from './drizzle.js';
export type { PrismaOf, PrismaWhere } from './prisma.js';
export type { Asked, No } from './shape.js';
export * from './typeql.js';
/** Whether a type is more than one: a JSON that names two concepts or two operations. */
type Several<K, All = K> = [K] extends [never] ? true : K extends All ? [All] extends [K] ? false : true : never;
/** What is wrong with a query's JSON, or `never`. */
type Wrong<J, Shape> = Several<keyof J> extends false ? keyof J extends keyof Shape ? Several<keyof J[keyof J]> extends false ? Misfit<J, Shape, ''> : 'the query names one operation' : `no concept ${keyof J & string}` : 'the query names one concept';
/** `unknown` for a query nothing is wrong with; else a type nothing has, which says why. */
type Verdict<Why> = [Why] extends [never] ? unknown : No<Why & string>;
type Outcomes<Op, T> = Op extends 'updateMany' ? ManyOutcome : Op extends 'upsert' ? UpsertOutcome<T> : Op extends 'create' | 'update' | 'delete' ? WriteOutcome<T> : ReadOutcome<T>;
type PrismaOutcome<S extends Schema, J, O> = {
    [N in keyof J & keyof S]: {
        [Op in keyof J[N]]: Outcomes<Op, PrismaAnswer<S, S[N], Op, J[N][Op], O>>;
    }[keyof J[N]];
}[keyof J & keyof S];
type DrizzleOutcome<S extends Schema, J, O> = {
    [N in keyof J & keyof S]: {
        [Op in keyof J[N]]: Op extends 'update' | 'insert' ? DrizzleWrote<S, S[N], Op, J[N][Op]> : Outcomes<Op, DrizzleAnswer<S, S[N], Op, J[N][Op], O>>;
    }[keyof J[N]];
}[keyof J & keyof S];
/** The syntaxes, for one key. */
export interface Syntax<S extends Schema> {
    /** `{ reading: { findMany: { … } } }`, as in `prisma.reading.findMany({ … })`. */
    prisma<const Q extends PrismaOf<S>, const O extends ReadOptions = Record<never, never>>(query: Q & Verdict<Wrong<Q, PrismaOf<S>>>, options?: O): Promise<PrismaOutcome<S, Q, O>>;
    /** `{ reading: { findMany: { … } } }`, as in `db.query.reading.findMany({ … })`. */
    drizzle<const Q extends DrizzleOf<S>, const O extends ReadOptions = Record<never, never>>(query: Q & Verdict<Wrong<Q, DrizzleOf<S>>>, options?: O): Promise<DrizzleOutcome<S, Q, O>>;
}
/** The name of a syntax that queries can be written in. */
export type SyntaxName = keyof Syntax<Schema>;
/**
 * Reads a query of any syntax into the PrismQL request it means, or throws a `RequestError`. For one
 * that is known only at run time; `parseRequest` judges the request, as it does every other.
 */
export declare function requestOf(schema: Schema, syntax: SyntaxName, query: unknown, options?: ReadOptions): Asked;
/** Where a request is run: an `Engine`, or anything that sends one to an engine elsewhere. */
export interface Runs<S extends Schema> {
    readonly schema: S;
    run(key: string, request: unknown): Promise<Outcome>;
}
/** Prisma and Drizzle for `key`. */
export declare function syntaxOf<const S extends Schema>(engine: Runs<S>, key: string): Syntax<S>;
