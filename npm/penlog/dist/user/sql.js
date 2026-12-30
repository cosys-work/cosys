/**
 * SQL over a log. A query is a view (MAVEN), and its plan says which kind before anything is read:
 *
 * - a free one is answered at once, and no later record takes the answer back. Its rows stay, and a
 *   count, least or greatest in them is a bound that moves one way;
 * - any other waits for a signed close, and says so. Asked for `asHeld`, it gives this device's
 *   answer and names the set of records it was read from; asked `under` a close that counts, it gives
 *   the exact answer over the records that close names.
 *
 * Any engine that makes and runs Substrait plans will do. `@cosys/datafusion` is one.
 *
 * @module
 */
import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { conceptKey, PenError } from '@cosys/meta';
import { ATTEST, ballotOf, canonicalJson, COMMITMENT, conflicts, counting, covers, scopeOfClose, subjectOf, } from '@cosys/prismql';
import { closedRows } from '../kernel/log.js';
import { Following, joined } from './follow.js';
import { byThen, frontierIn, readFor } from './frontier.js';
import { judge } from './plan.js';
import { cutOf, existing, lostIn, only, rowsOf } from './table.js';
import { leastOf, reached } from './why.js';
const sha = (text) => bytesToHex(sha256Bytes(typeof text === 'string' ? new TextEncoder().encode(text) : text));
/** The planner writes the time of asking into the plan, where it reads as any other value. */
const CLOCK = /\b(now|today|current_date|current_time|current_timestamp|localtime|localtimestamp)\b/i;
/** Answers of single tiles kept at hand, and the tiles asked about at once. */
const KEPT = 4096;
const AT_ONCE = 4;
/**
 * SQL over the records of a log, as the tables you name. Each plan is judged before it runs, so an answer
 * always says whether a later record could take it back.
 */
export class Sql {
    o;
    answers = new Map();
    plans = new Map();
    shape;
    /** Counts the times answers had to be forgotten. */
    epoch = 0;
    constructor(o) {
        this.o = o;
        this.shape = canonicalJson(o.tables);
        o.log.onLost?.(() => {
            this.epoch++;
            this.answers.clear();
        });
    }
    /** Judges a query without reading a record. */
    async judge(query, given = []) {
        const plan = await this.planOf(query, given);
        const verdict = judge(plan);
        const latest = verdict.standing === 'free' && verdict.reads.find((r) => this.o.tables[r.table]?.frontier);
        if (latest)
            return {
                standing: 'close',
                why: `a later version can replace one in ${latest.table}`,
                tables: [...new Set(verdict.reads.map((r) => r.table))],
            };
        if (typeof query !== 'string' || verdict.standing === 'close' || !CLOCK.test(query))
            return verdict;
        return {
            standing: 'close',
            why: 'the clock gives another answer each time it is asked',
            tables: [...new Set(verdict.reads.map((r) => r.table))],
        };
    }
    /** Answers SQL, or a Substrait plan made elsewhere. Rows come in no order without an `order by`. */
    async ask(query, options = {}) {
        const given = options.given ?? {};
        const givenNames = Object.keys(given);
        const taken = givenNames.find((n) => Object.hasOwn(this.o.tables, n));
        if (taken !== undefined)
            throw new Error(`${taken} is a table already`);
        const plan = await this.planOf(query, givenNames);
        const verdict = await this.judge(query, givenNames);
        const named = verdict.standing === 'free'
            ? [...new Set(verdict.reads.map((r) => r.table))]
            : verdict.tables.filter((t) => Object.hasOwn(this.o.tables, t) || Object.hasOwn(given, t));
        const names = named.filter((n) => !Object.hasOwn(given, n));
        const found = named.filter((n) => Object.hasOwn(given, n));
        for (const n of names)
            if (!Object.hasOwn(this.o.tables, n))
                throw new Error(`no table is named ${n}`);
        const time = options.asOf === undefined ? {} : { '@stamp': [null, options.asOf] };
        // The tables read for what their records say. A redaction leaves an answer that needs only which
        // records there are untouched.
        const content = new Set(verdict.standing === 'close'
            ? names
            : verdict.reads
                .filter((r) => !Object.hasOwn(given, r.table))
                .filter((r) => r.columns.some((c) => !this.isKept(r.table, c)))
                .map((r) => r.table));
        const loose = found.find((n) => given[n]?.standing === 'as-held');
        if (options.under !== undefined && found.length > 0)
            return { kind: 'refusal', reason: 'a close covers records, and not what a search found' };
        if (loose !== undefined && !options.asHeld)
            return { kind: 'refusal', reason: `${loose} may still change, so ask for this as held` };
        const lost = (held) => {
            const all = [lostOf(held, content), ...found.map((n) => given[n])];
            const of = (which) => [...new Set(all.flatMap((x) => x[which]))].sort();
            return { redacted: of('redacted'), moved: of('moved') };
        };
        const hits = Object.fromEntries(found.map((n) => [n, tableOfHits(given[n]?.value ?? [])]));
        if (options.under !== undefined)
            return this.under(plan, names, options.under, time, content);
        if (verdict.standing === 'free' && loose === undefined) {
            const held = await this.held(names, verdict, time, content);
            const rows = (verdict.perTile || (verdict.totals && verdict.reads.length === 1)) && found.length === 0
                ? await this.tileByTile(plan, names[0], held, verdict)
                : await this.run(plan, held, hits);
            const ways = Object.fromEntries(verdict.columns.map((c) => [c.name, c.way]));
            return {
                kind: 'response',
                standing: 'settled',
                rows,
                ways,
                ...lost(held),
            };
        }
        if (options.asHeld) {
            const held = await this.held(names, null, time, content);
            const latest = names.some((n) => this.o.tables[n]?.frontier);
            const all = latest ? await byThen(this.o.log, undefined, options.asOf) : [];
            const read = latest ? readFor(this.conceptsOf(names), all) : eachOnce(held, content);
            return {
                kind: 'response',
                standing: 'as-held',
                rows: await this.run(plan, this.latest(held, all), hits),
                cut: cutOf(read),
                ...lost(held),
            };
        }
        return this.defer(names, verdict.standing === 'close' ? verdict.why : 'what a search found may still change');
    }
    /**
     * Follows a free question: each `next()` gives the rows that came or moved since the one before. For a
     * selection, a join and most totals it reads only the new records with the tables they are joined to.
     * Refused as an error for a question that has to be closed, since its rows can be taken back.
     */
    async follow(query) {
        const plan = await this.planOf(query, []);
        const verdict = await this.judge(query);
        if (verdict.standing !== 'free')
            throw new PenError(`only an answer that stays can be followed: ${verdict.why}`);
        const names = [...new Set(verdict.reads.map((r) => r.table))];
        const none = names.find((n) => !Object.hasOwn(this.o.tables, n));
        if (none !== undefined)
            throw new PenError(`no table is named ${none}`);
        const content = this.contentOf(verdict);
        return new Following({
            verdict,
            epoch: () => this.epoch,
            held: () => this.held(names, verdict, {}, content),
            lost: (held) => lostOf(held, content),
            run: (parts) => this.run(plan, parts),
        });
    }
    /** The tables a free question reads for what their records say. */
    contentOf(verdict) {
        return new Set(verdict.reads
            .filter((r) => r.columns.some((c) => !this.isKept(r.table, c)))
            .map((r) => r.table));
    }
    /**
     * The records behind one row of a settled answer: a least set that gives the row by itself. A row with a
     * bound, such as a count, needs as many as the bound says, and more than `most` (100) are refused. The
     * question is asked again for every few records it finds, so ask this of a row and not of each one.
     */
    async why(query, row, options = {}) {
        const { given = {}, asOf, most = 100 } = options;
        const plan = await this.planOf(query, Object.keys(given));
        const verdict = await this.judge(query, Object.keys(given));
        if (verdict.standing !== 'free')
            return {
                kind: 'refusal',
                reason: `only a row that stays has records behind it: ${verdict.why}`,
            };
        const read = [...new Set(verdict.reads.map((r) => r.table))];
        const names = read.filter((n) => !Object.hasOwn(given, n));
        const loose = read.find((n) => Object.hasOwn(given, n) && given[n]?.standing === 'as-held');
        if (loose !== undefined)
            return { kind: 'refusal', reason: `${loose} may still change` };
        const content = this.contentOf(verdict);
        const held = await this.held(names, verdict, asOf === undefined ? {} : { '@stamp': [null, asOf] }, content);
        // One record can be a row of several tables, and is left out of all of them at once.
        const places = new Map();
        for (const [name, parts] of held)
            for (const part of parts)
                for (const at of part.rows) {
                    const id = part.tile.ids[at];
                    const place = places.get(id) ?? { author: part.tile.authors[at], in: [] };
                    place.in.push([name, part, at]);
                    places.set(id, place);
                }
        const hits = Object.fromEntries(read
            .filter((n) => Object.hasOwn(given, n))
            .map((n) => [n, tableOfHits(given[n]?.value ?? [])]));
        const ways = Object.fromEntries(verdict.columns.map((c) => [c.name, c.way]));
        const enough = async (some) => {
            const rows = new Map(names.map((n) => [n, new Map()]));
            for (const id of some)
                for (const [name, part, at] of places.get(id)?.in ?? []) {
                    const of = rows.get(name);
                    const those = of.get(part);
                    if (those)
                        those.push(at);
                    else
                        of.set(part, [at]);
                }
            const parts = new Map([...rows].map(([n, of]) => [n, [...of].map(([p, at]) => ({ tile: p.tile, rows: at }))]));
            return reached(row, await this.run(plan, parts, hits), ways);
        };
        const records = await leastOf([...places.keys()].sort(), enough, most);
        if (!records)
            return { kind: 'refusal', reason: `no ${most} records or fewer give this row` };
        return {
            kind: 'response',
            records: records.sort(),
            authors: [...new Set(records.map((id) => places.get(id)?.author))].sort(),
        };
    }
    /** Whether a redaction leaves this column: the record's own fields, but for its entity. */
    isKept(table, column) {
        const path = this.o.tables[table]?.columns[column]?.path;
        return path !== undefined && path.startsWith('@') && path !== '@entity';
    }
    planOf(query, given) {
        if (typeof query !== 'string')
            return Promise.resolve(query);
        const key = JSON.stringify([query, ...[...given].sort()]);
        let plan = this.plans.get(key);
        if (!plan) {
            const { engine, tables } = this.o;
            if (!engine.produceSubstrait)
                throw new Error('this engine makes no plans');
            const empty = [
                ...Object.keys(tables).map((n) => [n, this.tableOf(n, [])]),
                ...given.map((n) => [n, tableOfHits([])]),
            ];
            plan = engine.produceSubstrait(Object.fromEntries(empty), query);
            // A plan that names the time of asking is made again each time.
            if (!CLOCK.test(query))
                this.plans.set(key, plan);
            if (this.plans.size > KEPT)
                this.plans.delete(this.plans.keys().next().value);
            plan.catch(() => this.plans.delete(key));
        }
        return plan;
    }
    tableOf(name, parts) {
        const columns = Object.entries(this.o.tables[name].columns);
        const defs = columns.map(([, c]) => c);
        return {
            columns: columns.map(([n, c]) => [n, c.type]),
            rows: parts.flatMap((p) => rowsOf(p, defs)),
        };
    }
    async run(plan, parts, given = {}) {
        if (!this.o.engine.runSubstrait)
            throw new Error('this engine runs no plans');
        const tables = [...parts].map(([n, ps]) => [n, this.tableOf(n, ps)]);
        return this.o.engine.runSubstrait({ ...Object.fromEntries(tables), ...given }, plan);
    }
    /** The tiles each table needs. Bounds the plan puts on a packed number leave tiles out unread. */
    async held(names, verdict, time, content) {
        const out = new Map();
        for (const name of names) {
            const { concept, columns } = this.o.tables[name];
            const reads = verdict?.reads.filter((r) => r.table === name) ?? [];
            // Read twice, a table must hold what either reading asks for.
            const bounds = reads.length === 1 ? Object.entries(reads[0]?.bounds ?? {}) : [];
            const ranges = { ...time };
            for (const [column, [low, high]] of bounds) {
                const path = columns[column]?.path;
                if (path === undefined || columns[column]?.type !== 'int' || path.startsWith('@ref.'))
                    continue;
                const [a, b] = ranges[path] ?? [null, null];
                ranges[path] = [
                    a === null ? low : low === null ? a : Math.max(a, low),
                    b === null ? high : high === null ? b : Math.min(b, high),
                ];
            }
            const parts = await this.o.log.parts([concept], ranges);
            out.set(name, parts.map((p) => within(content.has(name) ? p : existing(p), time)));
        }
        return out;
    }
    /** Leaves in each table that asks for it only the latest versions, by what `all` supersedes. */
    latest(held, all) {
        return new Map([...held].map(([name, parts]) => {
            const which = this.o.tables[name]?.frontier;
            return [name, which ? frontierIn(parts, all, which).parts : parts];
        }));
    }
    /** The plan travels to each tile, and a tile never changes, so its share is worked out once. */
    async tileByTile(plan, table, held, { totals, columns }) {
        const parts = held.get(table) ?? [];
        if (parts.length === 0)
            return this.run(plan, held);
        const name = sha(`${sha(plan)} ${this.shape}`);
        const shares = new Array(parts.length);
        const queue = parts.entries();
        const worker = async () => {
            for (const [i, part] of queue) {
                const key = `${name} ${part.tile.id}`;
                // Read in part, for a time asked about or a row another tile gives, it is not kept.
                const { closed, rows, tile } = part;
                const whole = rows.length + closedRows(closed).length === tile.count;
                const { epoch } = this;
                const share = (whole ? this.answers.get(key) : undefined) ??
                    (await this.run(plan, new Map([[table, [part]]])));
                shares[i] = share;
                if (!whole || epoch !== this.epoch)
                    continue;
                this.answers.delete(key);
                this.answers.set(key, share);
                if (this.answers.size > KEPT)
                    this.answers.delete(this.answers.keys().next().value);
            }
        };
        await Promise.all(Array.from({ length: AT_ONCE }, worker));
        if (!totals)
            return shares.flat();
        return (joined(shares, columns.map((c, i) => [c.name, totals[i]])) ?? this.run(plan, held));
    }
    /**
     * Gets ready for the first question, so that nobody waits for it: loads the engine, which can take half
     * a second from a cold disk, and reads the tables into memory. Call it when the app opens.
     */
    async ready() {
        const names = Object.keys(this.o.tables);
        for (const n of names) {
            const { concept } = this.o.tables[n];
            const table = `"${n.replaceAll('"', '""')}"`;
            for (const query of [`select * from ${table}`, `select count(*) c from ${table}`])
                await this.run(await this.planOf(query, []), new Map(names.map((x) => [x, []])));
            this.tableOf(n, await this.o.log.parts([concept]));
        }
    }
    conceptsOf(names) {
        return [...new Set(names.map((n) => this.o.tables[n].concept))].sort();
    }
    /** What a close of these tables covers. PrismQL calls a concept by its name in the schema. */
    scopeOf(names) {
        const models = Object.entries(this.o.schema ?? {});
        const named = (key) => models.find(([, m]) => conceptKey(m.concept) === key)?.[0] ?? key;
        return { concepts: this.conceptsOf(names).map(named).sort(), entities: null };
    }
    async defer(names, why, name) {
        const concepts = this.conceptsOf(names);
        const cut = (await this.o.log.parts(concepts))
            .map(existing)
            .flatMap(({ tile, rows }) => rows.map((at) => tile.ids[at]))
            .sort();
        // Unnamed, a close is named by what it closes, as PrismQL names it.
        const scope = this.scopeOf(names);
        const proposal = {
            kind: 'close',
            name: name ?? sha(canonicalJson([scope, cut])),
            ...scope,
            cut,
        };
        return { kind: 'deferral', needs: 'close', why, awaits: subjectOf(proposal), proposal };
    }
    async under(plan, names, name, time, content) {
        const { log, schema } = this.o;
        if (!schema)
            return { kind: 'refusal', reason: 'no schema says who may close these concepts' };
        const subject = `close:${name}`;
        const records = await log.scan({ concepts: [COMMITMENT, ATTEST] });
        const found = counting(schema, ballotOf(records)).filter((c) => subjectOf(c.body) === subject);
        const first = found[0];
        if (!first)
            return this.defer(names, `${name} is not closed yet`, name);
        if (found.some((c) => conflicts(c.body, first.body)))
            return {
                kind: 'refusal',
                reason: `two closes named ${name} count, so a signer broke a promise`,
            };
        const body = first.body;
        if (!covers(scopeOfClose(body), this.scopeOf(names)))
            return { kind: 'refusal', reason: `${name} closes less than this reads` };
        const parts = await log.partsOf(body.cut);
        const have = new Set(parts.map(existing).flatMap(({ tile, rows }) => rows.map((at) => tile.ids[at])));
        const missing = body.cut.filter((id) => !have.has(id));
        if (missing.length > 0)
            return { kind: 'deferral', needs: 'records', missing };
        const held = new Map(names.map((n) => [
            n,
            parts
                .filter((p) => p.tile.concept === this.o.tables[n].concept)
                .map((p) => within(content.has(n) ? p : existing(p), time)),
        ]));
        const { redacted } = lostOf(held, content);
        if (redacted.length > 0)
            return {
                kind: 'refusal',
                reason: `${name} covers ${redacted.length} records that were redacted, so it has no exact answer now`,
            };
        const invalid = eachOnce(held, content).flatMap((p) => p.closed?.invalid ?? []).length;
        if (invalid > 0)
            return {
                kind: 'refusal',
                reason: `${name} covers ${invalid} records that do not hold what their concept says, so it has no exact answer`,
            };
        const sealed = eachOnce(held, content).flatMap((p) => [...(p.closed?.sealed ?? []), ...(p.closed?.moved ?? [])].map((at) => p.tile.ids[at]));
        if (sealed.length > 0)
            return { kind: 'deferral', needs: 'keys', missing: sealed.sort() };
        // The latest of what the close covers, and so for good.
        const rows = await this.run(plan, this.latest(held, parts.map((p) => within(p, time))));
        return {
            kind: 'response',
            standing: 'settled',
            rows,
            ways: {},
            redacted: [],
            moved: [],
            under: { subject, commitment: first.id },
        };
    }
}
const tableOfHits = (hits) => ({
    columns: [
        ['id', 'text'],
        ['distance', 'text'],
    ],
    rows: hits.map((h) => [h.id, String(h.distance)]),
});
/** The parts of these tables, those of one concept read under two names counted once. */
const eachOnce = (held, names) => [
    ...new Map([...names].flatMap((n) => held.get(n) ?? []).map((p) => [p.tile.id, p])).values(),
];
const lostOf = (held, content) => lostIn(eachOnce(held, content));
/** The rows of a part stamped inside the range, if there is one. */
function within(part, time) {
    const last = time['@stamp']?.[1];
    if (last === undefined || last === null)
        return part;
    return only(part, (at) => part.tile.stamps[at] <= last);
}
