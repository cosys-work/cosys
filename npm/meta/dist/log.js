/**
 * The pen-only log (ADR-37 §15, call T1; AGENTS.md rule 3 for every schema).
 *
 * A `PenLog` has no way to change or remove a record: `append` and `merge` are its only writes, and
 * both return a new log that holds every record the old one held. Merging is set union by id, so it
 * is commutative, associative and idempotent (a join), and two logs merged in any order agree.
 *
 * `penGuard` is the same rule for a SQL store: it refuses a statement that would overwrite or delete.
 *
 * @module
 */
/**
 * Where `@cosys/penlog` puts its way to open a log when it is loaded. This package does not depend on it,
 * and a program that holds two copies of this one still finds it.
 */
const KEEPER = Symbol.for('@cosys/penlog');
const keeper = () => globalThis[KEEPER];
/**
 * A log written in pen: records are added and never changed or removed. Every write returns a new
 * log that holds every record the old one held.
 */
export class PenLog {
    byId;
    /** The records in canonical order, sorted once: a fold reads the same log many times. */
    sorted = null;
    /**
     * A log a door takes a batch into. It is the only log whose `append` writes in place, so taking
     * a thousand records does not copy the map a thousand times; it is never handed out.
     */
    editable;
    constructor(byId, editable = false) {
        this.byId = byId;
        this.editable = editable;
    }
    static empty() {
        return new PenLog(new Map());
    }
    static of(records) {
        return PenLog.empty().appendAll(records);
    }
    /**
     * Opens a log that is kept. When the program has loaded `@cosys/penlog`, that package keeps it: on disk in the
     * engine given, and sealed when a vault is given. Without it the log is in memory, and an engine
     * or a vault is refused, since nothing here could use them.
     */
    static async open(options) {
        const keep = keeper();
        if (keep)
            return keep(options);
        if (options.engine || options.vault)
            throw new PenError('import @cosys/penlog to keep a log in an engine or a vault');
        return inMemory(options.door);
    }
    /**
     * A log a door takes a batch into: `append` adds in place, so each record of a set is checked
     * against what came before it without copying the held map per record. Its caller must not keep
     * or share it, and no log it was made from changes.
     */
    static editable(records = []) {
        return new PenLog(new Map(), true).appendAll(records);
    }
    /** Adds a record. A record already held (same id) is a no-op; a different record under a held id is refused. */
    append(r) {
        return this.appendAll([r]);
    }
    /**
     * Adds each record, one pass and one copy: the held map is copied the first time a record is
     * new, and every later one goes into that copy. Building a log of n records is therefore O(n),
     * where appending one at a time copies the map n times (2026-12-15, a read path measured at
     * 2.27 s for 8,000 records). A record already held is a no-op, and a different record under a
     * held id is refused, as `append` does it.
     */
    appendAll(records) {
        if (this.editable) {
            const map = this.byId;
            let changed = false;
            for (const r of records) {
                const held = map.get(r.id);
                if (held) {
                    if (!sameRecord(held, r))
                        throw new PenError(`id ${r.id} already holds a different record`);
                    continue;
                }
                map.set(r.id, r);
                changed = true;
            }
            if (changed)
                this.sorted = null;
            return this;
        }
        let next = null;
        for (const r of records) {
            const held = (next ?? this.byId).get(r.id);
            if (held) {
                if (!sameRecord(held, r))
                    throw new PenError(`id ${r.id} already holds a different record`);
                continue;
            }
            next ??= new Map(this.byId);
            next.set(r.id, r);
        }
        return next === null ? this : new PenLog(next);
    }
    /**
     * A read-only copy that does not see later writes to this log: a caller can hold it while the
     * log goes on growing. For an editable log the map is copied; an ordinary log needs no copy.
     */
    snapshot() {
        if (!this.editable)
            return this;
        const copy = new PenLog(new Map(this.byId), false);
        copy.sorted = this.sorted === null ? null : [...this.sorted];
        return copy;
    }
    /**
     * What an open log holds and this device can read, all of it or the part that `scan` asks for. A sealed record whose key is
     * not here has no entity, and is left out.
     */
    static async held(log, scan = {}) {
        return PenLog.of((await log.scan(scan)).filter((r) => r.entity !== ''));
    }
    /** Set union by id: the join of two logs. */
    merge(other) {
        return this.appendAll(other.records());
    }
    has(id) {
        return this.byId.has(id);
    }
    get(id) {
        return this.byId.get(id);
    }
    get size() {
        return this.byId.size;
    }
    /** Every record, in a canonical order (stamp, then id), so a fold over it is deterministic. */
    records() {
        this.sorted ??= [...this.byId.values()].sort(canonical);
        return this.sorted;
    }
    /** True when every record of this log is in `other`: log growth, `L ⊆ L′`. */
    within(other) {
        for (const id of this.byId.keys())
            if (!other.has(id))
                return false;
        return true;
    }
    /** The cut as of record time `t` (ADR-37 §14): the records stamped at or before `t`. */
    asOf(t) {
        return PenLog.of(this.records().filter((r) => r.stamp <= t));
    }
}
function inMemory(door) {
    let log = PenLog.empty();
    return {
        sealed: false,
        append: async (records) => {
            // Its own copies: what a caller does to a record later does not reach the log.
            const own = records.map((r) => JSON.parse(JSON.stringify(r)));
            for (const r of own) {
                const no = door(r);
                if (no !== null)
                    throw new PenError(`${r.id} is refused: ${String(no)}`);
            }
            log = log.appendAll(own);
        },
        scan: async (s) => structuredClone(log
            .records()
            .filter((r) => (s.concepts?.includes(r.concept) ?? true) &&
            (s.entities?.includes(r.entity) ?? true) &&
            (s.ids?.includes(r.id) ?? true) &&
            (!s.targets || r.refs.some((x) => s.targets?.includes(x.target))))),
    };
}
/** Thrown when a write would put a different record under an id the log already holds. */
export class PenError extends Error {
    name = 'PenError';
}
/** Stamp, then id: the order every fold in this SDK reads in. */
export const canonical = (a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const sameRecord = (a, b) => a.concept === b.concept &&
    a.author === b.author &&
    a.stamp === b.stamp &&
    a.entity === b.entity &&
    JSON.stringify(a.refs) === JSON.stringify(b.refs) &&
    JSON.stringify(a.body) === JSON.stringify(b.body);
/**
 * The pen rule for a SQL store: refuses `UPDATE`, `DELETE`, `REPLACE` and `INSERT OR REPLACE`
 * (and `UPSERT`'s `ON CONFLICT ... DO UPDATE`) on any table not listed as exempt. Comments and string
 * literals are stripped before the check, so a word inside them does not trip it.
 * Returns the reason it refuses, or `null`.
 */
export function penGuard(sql, exempt = []) {
    const text = sql
        .replace(/--[^\n]*/g, ' ')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/'(?:[^']|'')*'/g, "''")
        .toLowerCase();
    const exempted = (table) => exempt.map((e) => e.toLowerCase()).includes(table);
    const checks = [
        [/(?<!\bdo\s+)\bupdate\s+(?:or\s+\w+\s+)?["`[]?([\w.]+)/g, 'UPDATE'],
        [/\bdelete\s+from\s+["`[]?([\w.]+)/g, 'DELETE'],
        [/\binsert\s+or\s+replace\s+into\s+["`[]?([\w.]+)/g, 'INSERT OR REPLACE'],
        [/\breplace\s+into\s+["`[]?([\w.]+)/g, 'REPLACE'],
    ];
    if (/\bon\s+conflict\b[\s\S]*?\bdo\s+update\b/.test(text)) {
        const into = /\binsert\s+into\s+["`[]?([\w.]+)/.exec(text)?.[1] ?? '';
        if (!exempted(into))
            return `ON CONFLICT DO UPDATE on ${into}: records are written in pen (ADR-37 §15)`;
    }
    for (const [re, verb] of checks) {
        for (const m of text.matchAll(re)) {
            const table = m[1] ?? '';
            if (!exempted(table))
                return `${verb} on ${table}: records are written in pen (ADR-37 §15)`;
        }
    }
    return null;
}
