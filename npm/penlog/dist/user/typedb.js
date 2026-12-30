/**
 * TypeDB 3.15 or later as a graph that follows a log, over its HTTP interface. A record is an entity and
 * a link is a relation with two roles, so TypeDB's own queries work beside the ones here.
 *
 * Names go to it as parameters and never in the text of a query.
 *
 * @module
 */
import { withoutEndSlashes } from '../kernel/address.js';
import { inOrder } from './graph.js';
/** What the database holds. */
export const TYPEDB_SCHEMA = `define
attribute pen_id, value string;
attribute pen_kind, value string;
attribute pen_role, value string;
attribute pen_tile, value string;
entity pen_record, owns pen_id @key, owns pen_kind, plays pen_link:source, plays pen_link:target;
entity pen_taken, owns pen_tile @key;
relation pen_link, relates source, relates target, owns pen_role;`;
/** The most answers to one question. TypeDB leaves out the rest and warns, which is an error here. */
const MOST = 10_000_000;
/** Rows in one write. TypeDB stops at 10,000 answers when not told otherwise, and a write answers each row. */
const BATCH = 5000;
/** How often a tile is offered again when another program wrote at the same time. */
const TRIES = 20;
class Refused extends Error {
    status;
    constructor(status, why) {
        super(`TypeDB: ${why}`);
        this.status = status;
    }
}
/** A graph with `create`, which makes the database and what it holds. It can be called again. */
export function typedbGraph(options) {
    const { fetch, database, user, password } = options;
    const url = `${withoutEndSlashes(options.url)}/v1`;
    let token = null;
    const send = async (path, body, bearer) => {
        const r = await fetch(`${url}${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
                ...(body !== undefined && { 'content-type': 'application/json' }),
                ...(bearer !== undefined && { authorization: `Bearer ${bearer}` }),
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
        });
        const text = await r.text();
        if (r.ok)
            return text;
        let why = String(r.status);
        try {
            why = JSON.parse(text).message ?? why;
        }
        catch {
            // Not from TypeDB itself, so its status says it.
        }
        throw new Refused(r.status, why);
    };
    const signedIn = () => (token ??= send('/signin', { username: user, password })
        .then((t) => JSON.parse(t).token)
        .catch((e) => {
        token = null;
        throw e;
    }));
    const ask = async (path, body) => {
        const used = signedIn();
        try {
            return await send(path, body, await used);
        }
        catch (e) {
            // A token lasts a while. One that ran out is asked for again, once.
            if (!(e instanceof Refused) || e.status !== 401)
                throw e;
            if (token === used)
                token = null;
            return send(path, body, await signedIn());
        }
    };
    const answersOf = (text) => {
        const { answers, warning } = JSON.parse(text);
        if (warning)
            throw new Error(`TypeDB: ${warning}`);
        return (answers ?? []).map((x) => x.data);
    };
    const rowsOf = (text) => answersOf(text).map((data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.value ?? ''])));
    const read = async (query, givenRows) => rowsOf(await ask('/query', {
        databaseName: database,
        transactionType: 'read',
        query,
        commit: false,
        queryOptions: { answerCountLimit: MOST },
        ...(givenRows && { givenRows }),
    }));
    /** Runs all of `steps` in one transaction. */
    const write = async (steps) => {
        const { transactionId } = JSON.parse(await ask('/transactions/open', { databaseName: database, transactionType: 'write' }));
        const at = `/transactions/${transactionId}`;
        try {
            await steps(async (query, given) => {
                const out = [];
                for (let i = 0; i < given.length; i += BATCH)
                    out.push(...answersOf(await ask(`${at}/query`, { query, givenRows: given.slice(i, i + BATCH) })));
                return out;
            });
            await ask(`${at}/commit`, {});
        }
        catch (e) {
            await ask(`${at}/close`, {}).catch(() => undefined);
            throw e;
        }
    };
    /** Parameters for the roles asked for, and the test that a link is in one of them. */
    const byRole = ({ roles = [] }) => ({
        given: roles.map((_, i) => `, $role${i}: string`).join(''),
        pass: roles.map((_, i) => `, $role${i}`).join(''),
        values: Object.fromEntries(roles.map((role, i) => [`role${i}`, role])),
        test: roles.length
            ? `$l has pen_role $role; ${roles.map((_, i) => `{ $role == $role${i}; }`).join(' or ')};`
            : '',
    });
    const nothing = (q) => q.ids.length === 0 || q.roles?.length === 0;
    const each = (ids, more) => [...new Set(ids)].map((id) => ({ id, ...more }));
    return {
        create: async () => {
            const names = JSON.parse(await ask('/databases'));
            if (!names.databases.some((x) => x.name === database))
                await ask(`/databases/${encodeURIComponent(database)}`, {});
            await ask('/query', {
                databaseName: database,
                transactionType: 'schema',
                query: TYPEDB_SCHEMA,
                commit: true,
            });
        },
        taken: async () => new Set((await read('match $t isa pen_taken, has pen_tile $tile; select $tile;')).map((r) => r['tile'])),
        take: async (tile, nodes, links) => {
            const steps = async (run) => {
                // Each name once, since `put` would make one twice that comes twice. One that a link names before
                // its record comes stands without a kind.
                const names = each([...nodes.map((x) => x.id), ...links.map((x) => x.to)], {});
                const found = await run('given $id: string; put $r isa pen_record, has pen_id == $id;', names);
                const things = new Map(found.map((x) => [x['id']?.value, x['r']]));
                // From here on things are given and not looked up: a lookup reads every record until TypeDB has
                // counted them. A record's links never change, so they are written once, before its kind.
                await run(`given $a: pen_record, $b: pen_record, $role: string;
match not { $a has pen_kind $any; };
insert $l isa pen_link, links (source: $a, target: $b), has pen_role == $role;`, inOrder(links).map(({ from, role, to }) => ({
                    a: things.get(from),
                    b: things.get(to),
                    role,
                })));
                await run('given $r: pen_record, $kind: string; insert $r has pen_kind == $kind;', nodes.map(({ id, kind }) => ({ r: things.get(id), kind })));
                await run('given $tile: string; put $t isa pen_taken, has pen_tile == $tile;', [{ tile }]);
            };
            for (let left = TRIES;; left--)
                try {
                    return await write(steps);
                }
                catch (e) {
                    if (left === 1 || !(e instanceof Refused) || !/isolation conflict/.test(e.message))
                        throw e;
                }
        },
        links: async (q) => {
            if (nothing(q))
                return [];
            const { given, values, test } = byRole(q);
            const rows = await read(`given $id: string${given};
match $r isa pen_record, has pen_id == $id;
$l isa pen_link, links (${q.way === 'out' ? 'source: $r, target: $t' : 'source: $t, target: $r'}), has pen_role $in;
${test} $t has pen_id $other; select $id, $in, $other;`, each(q.ids, values));
            return inOrder(rows.map((r) => {
                const [id, other] = [r['id'], r['other']];
                const [from, to] = q.way === 'out' ? [id, other] : [other, id];
                return { from, role: r['in'], to };
            }));
        },
        reach: async (q) => {
            if (nothing(q))
                return [];
            const { given, pass, values, test } = byRole(q);
            const step = (from) => `$l isa pen_link, links (${q.way === 'out' ? `source: ${from}, target: $t` : `source: $t, target: ${from}`}); ${test}`;
            const rows = await read(`with fun reached($r: pen_record${given}) -> { pen_record }:
match { ${step('$r')} } or { let $m in reached($r${pass}); ${step('$m')} };
return { $t };
given $id: string${given};
match $r isa pen_record, has pen_id == $id; let $t in reached($r${pass}); $t has pen_id $found;
select $found; distinct;`, each(q.ids, values));
            return [...new Set(rows.map((r) => r['found']))].sort();
        },
    };
}
