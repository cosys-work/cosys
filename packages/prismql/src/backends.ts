/**
 * Prisma and Drizzle as backends: each a function that runs one of `sqlStore`'s statements through a
 * database handle the app already has, inside whatever connection, pool or encryption it set up.
 * The handles are described by shape, so this package depends on neither library.
 *
 * @module
 */

import type { SqlRunner } from './sql.ts';

/** The parameters of one of `sqlStore`'s statements, which carry no literals of their own. */
const PARAMETER = /\?|\$\d+/;

/** Prisma 7's client, or a transaction of it: its raw calls. */
export interface Prisma7Client {
  $queryRawUnsafe(text: string, ...params: unknown[]): Promise<unknown>;
  $executeRawUnsafe(text: string, ...params: unknown[]): Promise<number>;
}

/** Runs a store's statements through Prisma 7's client. */
export const prismaRunner =
  (client: Prisma7Client): SqlRunner =>
  async (text, params, columns) => {
    // Prisma sends a whole number as 32-bit when it fits, and a stamp's column holds 64.
    const sent = params.map((p) => (typeof p === 'number' ? BigInt(p) : p));
    if (columns) return (await client.$queryRawUnsafe(text, ...sent)) as never;
    await client.$executeRawUnsafe(text, ...sent);
    return [];
  };

type Plan = never;

/** Prisma 8's client, or a transaction of it, on Postgres: its raw lane. */
export interface Prisma8Client {
  readonly raw: {
    readonly sql: (
      strings: TemplateStringsArray,
      ...values: never[]
    ) => {
      returnsRow(spec: never): { build(): unknown };
      affectedCount(): { build(): unknown };
    };
  };
  query(plan: Plan): PromiseLike<unknown>;
  execute(plan: Plan): PromiseLike<unknown>;
}

/** Runs a store's statements through Prisma 8's client. */
export const prisma8Runner =
  (client: Prisma8Client): SqlRunner =>
  async (text, params, columns) => {
    const pieces = text.split(PARAMETER);
    const strings = Object.assign(pieces, { raw: pieces }) as readonly string[];
    const sent = params.map((p) => (typeof p === 'number' ? BigInt(p) : p));
    const q = client.raw.sql(strings as TemplateStringsArray, ...(sent as never[]));
    if (columns) {
      // Prisma 8 decodes a raw column only by a codec named for it.
      const row = columns.map((c) => [c, c === 'stamp' ? 'pg/int8@1' : 'pg/text@1']);
      const plan = q.returnsRow(Object.fromEntries(row) as never).build();
      return (await client.query(plan as Plan)) as never;
    }
    await client.execute(q.affectedCount().build() as Plan);
    return [];
  };

/** Drizzle's `sql` tag, passed in so that the app's own copy of Drizzle builds the statement. */
export interface DrizzleSql {
  raw(text: string): unknown;
  param(value: unknown): unknown;
  join(parts: unknown[]): unknown;
}

/** A Drizzle database: SQLite's `all` and `run`, or Postgres's `execute`. */
export type DrizzleDb =
  { all(q: never): unknown; run(q: never): unknown } | { execute(q: never): unknown };

/** Runs a store's statements through a Drizzle database. `sql` comes from your own `drizzle-orm`. */
export const drizzleRunner =
  (db: DrizzleDb, sql: DrizzleSql): SqlRunner =>
  async (text, params, columns) => {
    const pieces = text.split(PARAMETER);
    const q = sql.join(
      pieces.flatMap((piece, i) =>
        i === 0 ? [sql.raw(piece)] : [sql.param(params[i - 1]), sql.raw(piece)],
      ),
    ) as never;
    if ('execute' in db) {
      const result = (await db.execute(q)) as { rows?: unknown };
      // postgres.js gives the rows themselves; pg and PGlite give them under `rows`.
      return (Array.isArray(result) ? result : (result.rows ?? [])) as never;
    }
    if (!columns) return (await db.run(q), []);
    // `sqlite-proxy` gives a raw statement's rows as lists of values; a driver gives objects.
    const rows = (await db.all(q)) as (Record<string, unknown> | unknown[])[];
    return rows.map((row) =>
      Array.isArray(row) ? Object.fromEntries(columns.map((c, i) => [c, row[i]])) : row,
    );
  };
