/**
 * A table of versions for each concept, in SQLite: for questions that go by what is in the records, asked in SQL, or by
 * a library that writes it. The crate makes the same tables.
 *
 * Each record is a row with typed columns, so an update adds a row and a value of the past stays where it was. `<name>` gives
 * the versions in force, and `<name>_versions` all of them, with
 *
 * | column | what it says |
 * | --- | --- |
 * | `id`, `entity`, `author`, `stamp` | the record's own |
 * | `replaced_at` | the least stamp of the records held that replace or end it, or null while it is in force |
 * | `doubted` | 1 when a record that cannot be read here says it replaces or ends it |
 *
 * So `stamp <= ? and (replaced_at is null or replaced_at > ?)` gives what was in force at a time, as far as it is known now.
 *
 * @module
 */
import { canonicalJson } from '@cosys/prismql';
import { closedRows } from '../kernel/log.js';
import { KEY_MOVE } from '../kernel/sealed.js';
import { rowsOf } from './views.js';
const OWN = ['id', 'entity', 'author', 'stamp', 'replaced_at', 'doubted'];
const SQL_TYPE = { text: 'text', real: 'real', int: 'integer', bool: 'integer' };
/** Written with what the tables are made from. Another form of them is made again. */
const FORM = 1;
/** Under SQLite's oldest limit of 999 values in a statement. */
const VALUES = 900;
function checked(name, t) {
    const columns = Object.keys(t.columns);
    for (const x of [name, ...columns])
        if (!/^[a-z][a-z0-9_]*$/.test(x))
            throw new Error(`"${x}" is not a name of small letters, digits and _`);
    if (/^(sqlite|penlog)_|_(versions|replaced)$/.test(name))
        throw new Error(`${name} is the name of another table`);
    const own = columns.find((x) => OWN.includes(x));
    if (own !== undefined)
        throw new Error(`${name} has a column ${own} already`);
    for (const by of t.foundBy ?? [])
        if (by.length === 0 || !by.every((x) => OWN.includes(x) || columns.includes(x)))
            throw new Error(`${name} has no columns ${by.join(', ')}`);
}
function sqlOf(name, t) {
    const columns = Object.entries(t.columns).map(([c, { type }]) => `, "${c}" ${SQL_TYPE[type]}`);
    return [
        `create table "${name}_versions" (
  n integer primary key, id text not null unique, entity text not null, author text not null, stamp integer not null,
  replaced_at integer, doubted integer not null default 0${columns.join('')})`,
        `create index "${name}_entity" on "${name}_versions" (entity, stamp)`,
        `create view "${name}" as select * from "${name}_versions" where replaced_at is null`,
        `create table "${name}_replaced" (
  id text not null, by_id text not null, request text not null, entity text, stamp integer not null, primary key (id, by_id, request)) without rowid`,
        `create index "${name}_request" on "${name}_replaced" (request) where request != ''`,
        ...(t.foundBy ?? []).map((by, n) => `create index "${name}_by_${n}" on "${name}_versions" (${by.map((x) => `"${x}"`).join(', ')}, replaced_at)`),
    ];
}
const inBatches = (all, size) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');
/** The links that count for a version `v`: of its entity, or closed, and asked for where that is needed. */
const countsFor = (name, of) => `from "${name}_replaced" as r where r.id = v.id and ${of} and (
    r.request = '' or exists (select 1 from penlog_asks as a where a.id = r.request and (a.entity is null or a.entity = v.entity)
      and (a.target = v.id or (a.target = '*' and v.stamp <= a.stamp))))`;
/**
 * The tables of versions of one log. They are made from the log and can be thrown away. They hold content in the open, so give them a
 * file of their own that is encrypted, and a connection that nothing else writes through.
 */
export class VersionedTables {
    o;
    tables;
    last = Promise.resolve();
    made = false;
    constructor(o) {
        this.o = o;
        this.tables = Object.entries(o.tables);
        for (const [name, t] of this.tables)
            checked(name, t);
    }
    /**
     * Takes in what the log was brought since the last time, all in one step. Call it at the start and after every write, such as from
     * `onChange`. What was redacted is gone from the file once this ends. When it throws, the next call does the same again.
     */
    follow() {
        const mine = this.last.then(() => this.step());
        this.last = mine.catch(() => undefined);
        return mine;
    }
    async all(text, params = []) {
        return this.o.run(text, params);
    }
    /** All or nothing. */
    async whole(work) {
        await this.all('begin immediate');
        try {
            await work();
            await this.all('commit');
        }
        catch (e) {
            await this.all('rollback').catch(() => undefined);
            throw e;
        }
    }
    async make() {
        if (this.made)
            return;
        for (const pragma of ['journal_mode = wal', 'synchronous = full', 'secure_delete = on'])
            await this.all(`pragma ${pragma}`);
        const from = canonicalJson([FORM, this.o.tables]);
        await this.whole(async () => {
            await this.all('create table if not exists penlog_at (one integer primary key check (one = 1), mark text not null, made_from text not null)');
            const [was] = await this.all('select made_from from penlog_at');
            if (was?.['made_from'] === from)
                return;
            const old = await this.all("select type, name from sqlite_master where type in ('view', 'table') and name not like 'sqlite_%' and name != 'penlog_at' order by type desc");
            for (const x of old)
                await this.all(`drop ${String(x['type'])} "${String(x['name'])}"`);
            await this.all('create table penlog_asks (id text not null, target text not null, entity text, stamp integer not null, primary key (id, target)) without rowid');
            for (const [name, t] of this.tables)
                for (const text of sqlOf(name, t))
                    await this.all(text);
            await this.all("insert or replace into penlog_at values (1, '', ?)", [from]);
        });
        this.made = true;
    }
    async step() {
        await this.make();
        const { log } = this.o;
        const from = 'store' in log ? log.store : log;
        // Read first. What is written meanwhile is then looked at twice, and never missed.
        const mark = String(await from.mark?.());
        const [at] = await this.all('select mark from penlog_at');
        const was = String(at?.['mark'] ?? '');
        if (was === mark)
            return;
        const concepts = [
            ...new Set(this.tables.flatMap(([, t]) => [t.concept, t.endedBy ?? t.concept])),
        ];
        const came = was === '' ? null : ((await from.addedSince?.(was)) ?? null);
        const ids = came?.flatMap((r) => 
        // A move says something of another record. That one may have been open when the program last ran.
        r.concept === KEY_MOVE
            ? r.refs.map((x) => x.target)
            : concepts.includes(r.concept)
                ? r.id
                : []);
        const parts = ids
            ? (await log.partsOf([...new Set(ids)])).filter((p) => concepts.includes(p.tile.concept))
            : await log.parts(concepts);
        let forgot = false;
        await this.whole(async () => {
            const asked = await this.takeAsks(parts);
            for (const [name, t] of this.tables)
                if (await this.take(name, await this.newsOf(name, t, parts), asked))
                    forgot = true;
            await this.all('update penlog_at set mark = ?', [mark]);
        });
        // The pages that held what was forgotten are in the write-ahead file until it is emptied.
        if (forgot || was === '') {
            const [done] = await this.all('pragma wal_checkpoint(truncate)');
            if (forgot && Number(done?.['busy'] ?? 0) !== 0)
                throw new Error('what was forgotten is still in the old pages, which another reader holds');
        }
    }
    /** Notes what the requests among these ask for, and gives their ids. */
    async takeAsks(parts) {
        const requests = new Set(this.tables.map(([, t]) => t.endedBy));
        const asks = [];
        for (const { tile, rows, closed } of parts) {
            if (!requests.has(tile.concept))
                continue;
            const shut = new Set(closedRows(closed));
            for (const at of [...rows, ...shut]) {
                const refs = tile.refs(at);
                const targets = refs.filter((x) => x.role === 'asks').map((x) => x.target);
                // One that asks for everything and for a record too asks for nothing, as in PrismQL.
                if (refs.some((x) => x.role === 'retracts') ||
                    (targets.includes('*') && targets.length > 1))
                    continue;
                const entity = shut.has(at) ? null : tile.entities[at];
                for (const target of new Set(targets))
                    asks.push([tile.ids[at], target, entity, tile.stamps[at]]);
            }
        }
        await this.insert('penlog_asks (id, target, entity, stamp)', asks);
        return [...new Set(asks.map((x) => x[0]))];
    }
    async insert(into, all) {
        const width = all[0]?.length ?? 1;
        for (const some of inBatches(all, Math.max(1, Math.floor(VALUES / width))))
            await this.all(`insert or replace into ${into} values ${some.map(() => `(${marks(width)})`).join(', ')}`, some.flat());
    }
    /** What these parts say that the table does not have yet. */
    async newsOf(name, t, all) {
        const parts = all.filter((p) => p.tile.concept === t.concept);
        const ids = parts.flatMap((p) => [...p.rows, ...closedRows(p.closed)].map((at) => p.tile.ids[at]));
        const found = async (text) => {
            const out = new Set();
            for (const some of inBatches(ids, VALUES))
                for (const r of await this.all(text(marks(some.length)), some))
                    out.add(r['id']);
            return out;
        };
        const held = await found((m) => `select id from "${name}_versions" where id in (${m})`);
        const news = { rows: [], closed: [], links: [] };
        const seen = new Set();
        const columns = Object.values(t.columns);
        for (const p of parts) {
            const { tile } = p;
            /** Notes what a record replaces or ends, and gives whether it is a version itself: one that ends another is not. */
            const links = (at, entity) => {
                const refs = tile.refs(at);
                const [id, stamp] = [tile.ids[at], tile.stamps[at]];
                const request = refs.find((x) => x.role === 'answers')?.target ?? '';
                for (const x of refs)
                    if (x.role === 'supersedes')
                        news.links.push([x.target, id, '', entity, stamp]);
                    else if (x.role === 'retracts')
                        news.links.push([x.target, id, t.endedBy === undefined ? '' : request, entity, stamp]);
                return !refs.some((x) => x.role === 'retracts');
            };
            const cells = rowsOf(p, columns);
            p.rows.forEach((at, i) => {
                const id = tile.ids[at];
                if (held.has(id) || seen.has(id))
                    return;
                seen.add(id);
                const entity = tile.entities[at];
                if (!links(at, entity))
                    return;
                const own = [id, entity, tile.authors[at], tile.stamps[at]];
                const shown = (cells[i] ?? []).map((c) => (typeof c === 'boolean' ? Number(c) : c));
                news.rows.push([...own, ...shown]);
            });
            for (const at of closedRows(p.closed)) {
                const id = tile.ids[at];
                if (held.has(id))
                    news.closed.push(id);
                // What it replaces still counts as a doubt. Its entity is not known.
                links(at, null);
            }
        }
        return news;
    }
    /** Gives whether something was forgotten. */
    async take(name, { rows, closed, links }, asked) {
        for (const some of inBatches(closed, VALUES))
            await this.all(`delete from "${name}_versions" where id in (${marks(some.length)})`, some);
        await this.insert(`"${name}_replaced" (id, by_id, request, entity, stamp)`, links);
        const table = this.o.tables[name];
        const columns = ['id', 'entity', 'author', 'stamp', ...Object.keys(table.columns)];
        await this.insert(`"${name}_versions" (${columns.map((c) => `"${c}"`).join(', ')})`, rows);
        const again = new Set([...links, ...rows].map((x) => x[0]));
        for (const some of inBatches(asked, VALUES))
            for (const x of await this.all(`select id from "${name}_replaced" where request != '' and request in (${marks(some.length)})`, some))
                again.add(x['id']);
        for (const some of inBatches([...again], VALUES))
            await this.all(`update "${name}_versions" as v set
  replaced_at = (select min(r.stamp) ${countsFor(name, 'r.entity = v.entity')}),
  doubted = exists (select 1 ${countsFor(name, 'r.entity is null')})
where id in (${marks(some.length)}) and (replaced_at is not null or doubted = 1 or exists (select 1 from "${name}_replaced" as r where r.id = v.id))`, some);
        return closed.length > 0;
    }
}
