/**
 * Prisma and Drizzle as backends: each a function that runs one of `sqlStore`'s statements through a
 * database handle the app already has, inside whatever connection, pool or encryption it set up.
 * The handles are described by shape, so this package depends on neither library.
 *
 * @module
 */
import type { SqlRunner } from './sql.js';
/** Prisma 7's client, or a transaction of it: its raw calls. */
export interface Prisma7Client {
    $queryRawUnsafe(text: string, ...params: unknown[]): Promise<unknown>;
    $executeRawUnsafe(text: string, ...params: unknown[]): Promise<number>;
}
/** Runs a store's statements through Prisma 7's client. */
export declare const prismaRunner: (client: Prisma7Client) => SqlRunner;
type Plan = never;
/** Prisma 8's client, or a transaction of it, on Postgres: its raw lane. */
export interface Prisma8Client {
    readonly raw: {
        readonly sql: (strings: TemplateStringsArray, ...values: never[]) => {
            returnsRow(spec: never): {
                build(): unknown;
            };
            affectedCount(): {
                build(): unknown;
            };
        };
    };
    query(plan: Plan): PromiseLike<unknown>;
    execute(plan: Plan): PromiseLike<unknown>;
}
/** Runs a store's statements through Prisma 8's client. */
export declare const prisma8Runner: (client: Prisma8Client) => SqlRunner;
/** Drizzle's `sql` tag, passed in so that the app's own copy of Drizzle builds the statement. */
export interface DrizzleSql {
    raw(text: string): unknown;
    param(value: unknown): unknown;
    join(parts: unknown[]): unknown;
}
/** A Drizzle database: SQLite's `all` and `run`, or Postgres's `execute`. */
export type DrizzleDb = {
    all(q: never): unknown;
    run(q: never): unknown;
} | {
    execute(q: never): unknown;
};
/** Runs a store's statements through a Drizzle database. `sql` comes from your own `drizzle-orm`. */
export declare const drizzleRunner: (db: DrizzleDb, sql: DrizzleSql) => SqlRunner;
export {};
