/**
 * Prisma and Drizzle as backends: each a function that runs one of `sqlStore`'s statements through a
 * database handle the app already has, inside whatever connection, pool or encryption it set up.
 * The handles are described by shape, so this package depends on neither library.
 *
 * @module
 */
/** The parameters of one of `sqlStore`'s statements, which carry no literals of their own. */
const PARAMETER = /\?|\$\d+/;
/** Runs a store's statements through Prisma 7's client. */
export const prismaRunner = (client) => async (text, params, columns) => {
    // Prisma sends a whole number as 32-bit when it fits, and a stamp's column holds 64.
    const sent = params.map((p) => (typeof p === 'number' ? BigInt(p) : p));
    if (columns)
        return (await client.$queryRawUnsafe(text, ...sent));
    await client.$executeRawUnsafe(text, ...sent);
    return [];
};
/** Runs a store's statements through Prisma 8's client. */
export const prisma8Runner = (client) => async (text, params, columns) => {
    const pieces = text.split(PARAMETER);
    const strings = Object.assign(pieces, { raw: pieces });
    const sent = params.map((p) => (typeof p === 'number' ? BigInt(p) : p));
    const q = client.raw.sql(strings, ...sent);
    if (columns) {
        // Prisma 8 decodes a raw column only by a codec named for it.
        const row = columns.map((c) => [c, c === 'stamp' ? 'pg/int8@1' : 'pg/text@1']);
        const plan = q.returnsRow(Object.fromEntries(row)).build();
        return (await client.query(plan));
    }
    await client.execute(q.affectedCount().build());
    return [];
};
/** Runs a store's statements through a Drizzle database. `sql` comes from your own `drizzle-orm`. */
export const drizzleRunner = (db, sql) => async (text, params, columns) => {
    const pieces = text.split(PARAMETER);
    const q = sql.join(pieces.flatMap((piece, i) => i === 0 ? [sql.raw(piece)] : [sql.param(params[i - 1]), sql.raw(piece)]));
    if ('execute' in db) {
        const result = (await db.execute(q));
        // postgres.js gives the rows themselves; pg and PGlite give them under `rows`.
        return (Array.isArray(result) ? result : (result.rows ?? []));
    }
    if (!columns)
        return (await db.run(q), []);
    // `sqlite-proxy` gives a raw statement's rows as lists of values; a driver gives objects.
    const rows = (await db.all(q));
    return rows.map((row) => Array.isArray(row) ? Object.fromEntries(columns.map((c, i) => [c, row[i]])) : row);
};
