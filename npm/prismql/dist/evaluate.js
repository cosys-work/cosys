/**
 * What a read means: a pure function of a set of records. Every backend's answers come from here,
 * so two backends holding the same records give the same answer.
 *
 * @module
 */
import { canonical, conceptKey, targets } from '@cosys/meta';
import { signOf } from './calm.js';
import { ALL, columnOf, EVERYTHING } from './request.js';
import { hasLater, modelOf } from './schema.js';
/** An entry has a body; a retraction has none and is never a row. */
export const isRow = (r) => targets(r, 'retracts').length === 0;
/**
 * Whether this device cannot open a record, as one that was redacted. It has no entity then, and says nothing of what it held.
 * Its concept and refs stay readable, so what it replaced, ended or asked for stays so.
 */
export const isClosed = (r) => r.entity === '';
/**
 * Whether a request asks for a record to be ended: it lists the record, or it asks for everything about its entity and was
 * not made before the record. One that says both or neither asks for nothing.
 */
export function asksFor(request, r) {
    const asked = targets(request, 'asks');
    const fits = isClosed(request) || request.entity === r.entity;
    if (asked.includes(ALL))
        return fits && asked.length === 1 && r.stamp <= request.stamp;
    return fits && asked.includes(r.id);
}
function soughtBy(t) {
    if (typeof t !== 'object')
        return { in: [t] };
    if (t.equals !== undefined)
        return { in: [t.equals] };
    if (t.in !== undefined)
        return { in: t.in };
    const from = t.gte ?? t.gt ?? t.startsWith;
    const to = t.lte ?? t.lt;
    return from === undefined && to === undefined
        ? null
        : { ...(from !== undefined && { from }), ...(to !== undefined && { to }) };
}
/** An order is made anew, and not added to, past this many rows at once. */
const FEW = 32;
/** Rows in canonical order, and an order of them by each column that was asked for more than once. It never changes. */
class List {
    rows;
    orders;
    asked;
    constructor(rows, orders = [], asked = []) {
        this.rows = rows;
        this.orders = new Map(orders);
        this.asked = new Set(asked);
    }
    among(h, m, where) {
        let least = null;
        for (const [column, test] of columnTests(m, where)) {
            const sought = soughtBy(test);
            const found = sought && this.find(h, column, sought);
            if (found && (!least || found.length < least.length))
                least = found;
        }
        // Past a part of the rows, going through all of them in order costs less than sorting what was found.
        if (!least || least.length * 4 > this.rows.length)
            return this.rows;
        return [...new Set(least)].sort((a, b) => h.order(a, b)).map((at) => h.at(at));
    }
    /** The list without `gone`, and with others, each at its place. */
    next(h, added, gone) {
        const kept = gone.size > 0 ? this.rows.filter((r) => !gone.has(r)) : this.rows;
        const left = new Set([...gone].map((r) => h.placeOf(r)));
        const orders = added.length > FEW ? [] : [...this.orders];
        return new List(merged(kept, added), orders.map(([column, { values, at }]) => {
            const stays = (_, i) => !left.has(at[i]);
            const order = left.size > 0
                ? { values: values.filter(stays), at: at.filter(stays) }
                : { values: [...values], at: [...at] };
            for (const r of added) {
                const value = valueOf(r, column);
                if (value === undefined)
                    continue;
                const mine = h.placeOf(r);
                // Among its equals, where it comes in the log.
                const place = firstWhere(order.at.length, (i) => {
                    const v = order.values[i];
                    return v > value || (v === value && h.order(order.at[i], mine) > 0);
                });
                order.values.splice(place, 0, value);
                order.at.splice(place, 0, mine);
            }
            return [column, order];
        }), this.asked);
    }
    /** The places of the rows whose value may be the one sought, or `null` when the column has no order yet. */
    find(h, column, sought) {
        const order = this.orderOf(h, column);
        if (!order)
            return null;
        const { values, at } = order;
        const between = (from, to) => at.slice(from === undefined ? 0 : firstWhere(at.length, (i) => values[i] >= from), to === undefined ? at.length : firstWhere(at.length, (i) => values[i] > to));
        return 'in' in sought
            ? sought.in.flatMap((v) => (sameKind(values, v) ? between(v, v) : []))
            : between(sought.from, sought.to);
    }
    orderOf(h, column) {
        const held = this.orders.get(column);
        if (held)
            return held;
        // Once is answered as quickly by going through the rows.
        if (!this.asked.has(column)) {
            this.asked.add(column);
            return null;
        }
        const pairs = this.rows.flatMap((r) => {
            const v = valueOf(r, column);
            return v === undefined ? [] : [[v, h.placeOf(r)]];
        });
        pairs.sort(([a, i], [b, j]) => (a < b ? -1 : a > b ? 1 : h.order(i, j)));
        const order = { values: pairs.map(([v]) => v), at: pairs.map(([, at]) => at) };
        this.orders.set(column, order);
        return order;
    }
}
/** The rows of one concept: every version, and the current ones, each listed when it is first asked for. */
class Rows {
    m;
    key;
    all;
    current;
    constructor(m, key) {
        this.m = m;
        this.key = key;
    }
    every(h) {
        return (this.all ??= new List(this.of(h)));
    }
    live(h) {
        // Where nothing is replaced or ended, every row is current.
        if (!hasLater(this.m))
            return this.every(h);
        return (this.current ??= new List((this.all?.rows ?? this.of(h)).filter((r) => h.isLive(r))));
    }
    /** The rows once `added` came and `gone` are no longer current. */
    next(h, added, gone) {
        const out = new Rows(this.m, this.key);
        const later = hasLater(this.m);
        // The orders of every version are made anew: they are seldom asked for, and long.
        out.all =
            this.all &&
                (later ? new List(merged(this.all.rows, added)) : this.all.next(h, added, new Set()));
        const live = added.filter((r) => h.isLive(r));
        out.current = this.current?.next(h, live, gone);
        return out;
    }
    of(h) {
        return h.records.filter((r) => r.concept === this.key && isRow(r));
    }
}
/** A value of another type is equal to none of them. */
const sameKind = (values, v) => values.length > 0 && typeof values[0] === typeof v;
/** Two lists in canonical order as one. */
function merged(rows, added) {
    const [last, first] = [rows[rows.length - 1], added[0]];
    const out = [...rows, ...added];
    return last && first && canonical(last, first) > 0 ? out.sort(canonical) : out;
}
/** The first place where a test holds, given that it holds from there on. */
function firstWhere(length, holds) {
    let low = 0;
    let high = length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (holds(middle))
            high = middle;
        else
            low = middle + 1;
    }
    return low;
}
/** The tests on columns that every row of the answer passes, also those under `AND`. */
function columnTests(m, w) {
    return Object.entries(w).flatMap(([k, v]) => {
        if (k === 'AND')
            return v.flatMap((x) => columnTests(m, x));
        return k !== 'OR' && k !== 'NOT' && columnOf(m, k) ? [[k, v]] : [];
    });
}
/** The ids that a record replaces or ends. */
const laterOf = (r) => [...targets(r, 'supersedes'), ...targets(r, 'retracts')];
/** A later record and one that it replaces or ends. */
export const pairOf = (later, target) => `${later} ${target}`;
function put(to, r) {
    const at = to.all.length;
    const last = to.all[at - 1];
    if (last && canonical(last, r) > 0)
        to.inOrder = false;
    to.all.push(r);
    if (isClosed(r))
        to.closed.push(at);
    to.byId.set(r.id, at);
    for (const x of r.refs) {
        const list = to.byTarget.get(x.target);
        if (list)
            list.push(at);
        else
            to.byTarget.set(x.target, [at]);
    }
}
function indexOf(records, asOf) {
    const index = {
        ...{ all: [], closed: [], byId: new Map(), byTarget: new Map() },
        inOrder: true,
    };
    for (const r of records.filter((x) => x.stamp <= asOf).sort(canonical))
        put(index, r);
    return index;
}
/** A set of records, indexed for reads. It never changes: `with` gives another. */
export class Held {
    schema;
    asOf;
    isVoid;
    index;
    size;
    /** For a concept whose records are ended at a request: the concept of that request. */
    asked = new Map();
    rowsOf = new Map();
    opened;
    seenOnce;
    behindOnce;
    constructor(schema, records, asOf = Number.POSITIVE_INFINITY, 
    /** Those where an author behind the later record had no say over the other. */
    isVoid = new Map(), index = indexOf(records, asOf)) {
        this.schema = schema;
        this.asOf = asOf;
        this.isVoid = isVoid;
        this.index = index;
        this.size = index.all.length;
        for (const m of Object.values(schema)) {
            const request = typeof m.delete === 'string' ? modelOf(schema, m.delete) : undefined;
            if (request)
                this.asked.set(conceptKey(m.concept), conceptKey(request.concept));
        }
    }
    /**
     * These and others, none of them held here, for the cost of the others and of what is current. `isVoid` holds every pair that
     * was void here, and those that came with the others. `null` where it takes going through everything again: when others were
     * already added to these, or when a pair held here is void only now, since a record may then be current again.
     */
    with(others, isVoid = this.isVoid) {
        const { index, size } = this;
        if (index.all.length !== size)
            return null;
        for (const [pair, { later, target }] of isVoid)
            if (!this.isVoid.has(pair) && this.get(later) && this.get(target))
                return null;
        const added = others.filter((r) => r.stamp <= this.asOf).sort(canonical);
        // A pair that is void now has one side that is not held here, and nothing came that is.
        if (added.length === 0)
            return this;
        for (const r of added)
            put(index, r);
        const next = new Held(this.schema, [], this.asOf, isVoid, index);
        // What the new ones may have replaced or ended: what they name, and what is named by a deletion that waited for its request.
        const touched = new Set(added.flatMap((r) => [
            ...laterOf(r),
            ...next
                .naming(r.id)
                .flatMap((x) => (targets(x, 'answers').includes(r.id) ? laterOf(x) : [])),
        ]));
        const gone = [...touched].flatMap((id) => {
            const r = next.get(id);
            return r && !next.isLive(r) ? [r] : [];
        });
        for (const [key, rows] of this.rowsOf) {
            const mine = added.filter((r) => r.concept === key && isRow(r) && !isClosed(r));
            const out = new Set(gone.filter((r) => r.concept === key && !isClosed(r)));
            next.rowsOf.set(key, mine.length + out.size > 0 ? rows.next(next, mine, out) : rows);
        }
        return next;
    }
    /** Those that are open, in canonical order. */
    get records() {
        return (this.opened ??= this.open());
    }
    open() {
        const { all, closed, inOrder } = this.index;
        const mine = all.slice(0, this.size);
        const open = closed.length === 0 ? mine : mine.filter((r) => !isClosed(r));
        return inOrder ? open : open.sort(canonical);
    }
    get closed() {
        const { all, closed, inOrder } = this.index;
        const mine = closed.flatMap((at) => (at < this.size ? [all[at]] : []));
        return inOrder ? mine : mine.sort(canonical);
    }
    /** How many records an answer was read from. */
    get count() {
        return this.size - this.closed.length + this.behindIt.length;
    }
    /** The record at a place, the place of a record held here, and which of two places comes first in canonical order. */
    at(place) {
        return this.index.all[place];
    }
    placeOf(r) {
        return this.index.byId.get(r.id);
    }
    order(a, b) {
        return this.index.inOrder ? a - b : canonical(this.at(a), this.at(b));
    }
    get(id) {
        const at = this.index.byId.get(id);
        return at === undefined || at >= this.size ? undefined : this.index.all[at];
    }
    /** The records with a ref to this one, in canonical order. */
    naming(id) {
        const { all, byTarget, inOrder } = this.index;
        const out = [];
        for (const at of byTarget.get(id) ?? [])
            if (at < this.size)
                out.push(all[at]);
        return inOrder ? out : out.sort(canonical);
    }
    /** The closed records among `seen`: whoever asks is told that the answer relies on what they say of themselves. */
    get behind() {
        return this.behindIt.map((x) => x.id);
    }
    /** What an answer was read from: the open records, and the closed ones that replace, end or ask for the end of one. */
    get seen() {
        return (this.seenOnce ??=
            this.behindIt.length === 0 ? this.records : [...this.records, ...this.behindIt]);
    }
    /** Found from the closed records and what names them, so that the open ones are not gone through. */
    get behindIt() {
        return (this.behindOnce ??= this.findBehind());
    }
    findBehind() {
        const later = (x) => laterOf(x).some((id) => {
            const r = this.get(id);
            return r !== undefined && !isClosed(r);
        });
        return this.closed.filter((x) => later(x) ||
            this.naming(x.id).some((y) => targets(y, 'answers').includes(x.id) && (!isClosed(y) || later(y))));
    }
    rows(m) {
        return this.table(m).every(this).rows;
    }
    /** The rows that may pass a filter, in canonical order: all that do are among them. */
    among(m, where, live) {
        const table = this.table(m);
        return (live ? table.live(this) : table.every(this)).among(this, m, where);
    }
    table(m) {
        const key = conceptKey(m.concept);
        let table = this.rowsOf.get(key);
        if (!table)
            this.rowsOf.set(key, (table = new Rows(m, key)));
        return table;
    }
    /** The records that replace or end `r`. Only a record of its concept and entity can, or a closed one of its concept. */
    later(r, role) {
        return this.naming(r.id)
            .filter((x) => x.concept === r.concept && (x.entity === r.entity || isClosed(x)))
            .filter((x) => targets(x, role).includes(r.id) &&
            !this.isVoid.has(pairOf(x.id, r.id)) &&
            (role !== 'retracts' || this.isAsked(x, r)))
            .map((x) => x.id);
    }
    /** Whether `x`, which ends `r`, counts: at once, or when it answers a held request for `r`, in whatever order the two came. */
    isAsked(x, r) {
        const concept = this.asked.get(x.concept);
        return (concept === undefined ||
            targets(x, 'answers').some((id) => {
                const request = this.get(id);
                return request?.concept === concept && isRow(request) && asksFor(request, r);
            }));
    }
    isLive(r) {
        return this.later(r, 'supersedes').length === 0 && this.later(r, 'retracts').length === 0;
    }
    /** The records a relation leads to. A `many` relation hides replaced records when `live`. */
    related(r, rel, live) {
        const m = modelOf(this.schema, rel.concept);
        const key = conceptKey(m.concept);
        const found = rel.kind === 'one'
            ? targets(r, rel.role).flatMap((id) => this.get(id) ?? [])
            : this.naming(r.id).filter((x) => targets(x, rel.role).includes(r.id));
        return found.filter((x) => x.concept === key &&
            isRow(x) &&
            !isClosed(x) &&
            (rel.kind === 'one' || !live || this.isLive(x)));
    }
}
/** A record's value for a field or column; `undefined` when an optional field is absent. */
const valueOf = (r, name) => name === 'id' || name === 'entity' || name === 'author' || name === 'stamp'
    ? r[name]
    : Object.hasOwn(r.body, name)
        ? r.body[name]
        : undefined;
const TESTS = {
    equals: (v, t) => v === t,
    not: (v, t) => v !== t,
    in: (v, t) => t.includes(v),
    notIn: (v, t) => !t.includes(v),
    lt: (v, t) => v < t,
    lte: (v, t) => v <= t,
    gt: (v, t) => v > t,
    gte: (v, t) => v >= t,
    contains: (v, t) => String(v).includes(t),
    startsWith: (v, t) => String(v).startsWith(t),
    endsWith: (v, t) => String(v).endsWith(t),
    isSet: (_v, t) => t,
};
/** An absent field passes `not`, `notIn` and `isSet: false`, and no other test. */
function passes(v, t) {
    if (typeof t !== 'object')
        return v === t;
    return Object.entries(t).every(([k, x]) => v === undefined
        ? k === 'not' || k === 'notIn' || (k === 'isSet' && x === false)
        : TESTS[k](v, x));
}
/** Whether a record passes a filter, given what is held. `live` leaves out related records that were replaced or ended. */
export function matches(h, m, r, w, live) {
    return Object.entries(w).every(([k, v]) => {
        if (k === 'AND')
            return v.every((x) => matches(h, m, r, x, live));
        if (k === 'OR')
            return v.some((x) => matches(h, m, r, x, live));
        if (k === 'NOT')
            return !matches(h, m, r, v, live);
        if (columnOf(m, k))
            return passes(valueOf(r, k), v);
        const rel = m.relations?.[k];
        const target = modelOf(h.schema, rel.concept);
        const found = h.related(r, rel, live);
        const t = v;
        const is = (x, inner) => matches(h, target, x, inner, live);
        return ((t.some === undefined || found.some((x) => is(x, t.some))) &&
            (t.none === undefined || !found.some((x) => is(x, t.none))) &&
            (t.every === undefined || found.every((x) => is(x, t.every))));
    });
}
/** A record as a row, its marks beside it when `marked`. */
export function rowOf(h, m, r, marked, live = true, args = {}) {
    const all = {
        id: r.id,
        entity: r.entity,
        author: r.author,
        stamp: r.stamp,
        ...r.body,
        ...(m.asks && { asks: targets(r, 'asks').includes(ALL) ? EVERYTHING : targets(r, 'asks') }),
    };
    // The id stays, so two rows never look like one.
    const row = args.select
        ? Object.fromEntries(Object.entries(all).filter(([k]) => k === 'id' || Object.hasOwn(args.select, k)))
        : all;
    if (marked && hasLater(m)) {
        row['replacedBy'] = h.later(r, 'supersedes');
        row['endedBy'] = h.later(r, 'retracts');
    }
    for (const [k, v] of Object.entries(args.include ?? {})) {
        const rel = m.relations?.[k];
        const target = modelOf(h.schema, rel.concept);
        const inner = v !== true && v.include ? { include: v.include } : {};
        const found = h
            .related(r, rel, live)
            .map((x) => rowOf(h, target, x, rel.kind === 'one' || !live, live, inner));
        row[k] = rel.kind === 'one' ? (found[0] ?? null) : found;
    }
    return row;
}
const compare = (a, b) => a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a < b ? -1 : 1;
const NAMES = ['_sum', '_avg', '_min', '_max'];
/**
 * Aggregates over records. A `free` one states only what no later record can take back: a count, a
 * sum of one sign, a greatest and a least are given as `atLeast` or `atMost`.
 */
export function aggregates(m, rs, a, free) {
    const bound = (v, up) => !free || v === null ? v : up ? { atLeast: v } : { atMost: v };
    const out = {};
    if (a._count)
        out['_count'] = bound(rs.length, true);
    for (const name of NAMES) {
        if (!a[name])
            continue;
        const of = {};
        for (const f of Object.keys(a[name])) {
            const vs = rs.map((r) => valueOf(r, f)).filter((v) => typeof v === 'number');
            const sum = vs.reduce((x, y) => x + y, 0);
            if (name === '_sum')
                of[f] = bound(sum, signOf(m, f) !== -1);
            else if (vs.length === 0)
                of[f] = null;
            else if (name === '_avg')
                of[f] = sum / vs.length;
            else if (name === '_max')
                of[f] = bound(vs.reduce((x, y) => Math.max(x, y)), true);
            else
                of[f] = bound(vs.reduce((x, y) => Math.min(x, y)), false);
        }
        out[name] = of;
    }
    return out;
}
/** The records of a concept that pass a filter, in canonical order: the current ones when `live`. */
export function matching(h, m, where, live) {
    return h.among(m, where, live).filter((x) => matches(h, m, x, where, live));
}
/** The answer to a read over the records held. `free` marks aggregates as bounds. */
export function evaluate(h, r, free) {
    const m = modelOf(h.schema, r.concept);
    if (r.op === 'findUnique') {
        const found = h
            .among(m, r.args.where, false)
            .find((x) => matches(h, m, x, r.args.where, false));
        return found ? rowOf(h, m, found, true, false) : null;
    }
    const live = r.args.versions !== 'all';
    const rows = matching(h, m, r.args.where ?? {}, live);
    if (r.op === 'aggregate')
        return aggregates(m, rows, r.args, free);
    if (r.op === 'groupBy') {
        const groups = new Map();
        for (const x of rows) {
            const key = JSON.stringify(r.args.by.map((k) => valueOf(x, k) ?? null));
            const held = groups.get(key);
            if (held)
                held.push(x);
            else
                groups.set(key, [x]);
        }
        return [...groups]
            .sort(([a], [b]) => compare(a, b))
            .map(([key, rs]) => ({
            by: Object.fromEntries(JSON.parse(key).map((v, i) => [r.args.by[i], v])),
            ...aggregates(m, rs, r.args, free),
        }));
    }
    const order = (r.args.orderBy ?? []).flatMap((o) => Object.entries(o));
    // `rows` is in canonical order and the sort is stable, so ties fall the same way everywhere.
    const sorted = [...rows].sort((a, b) => {
        for (const [k, way] of order) {
            const c = compare(valueOf(a, k), valueOf(b, k));
            if (c !== 0)
                return way === 'asc' ? c : -c;
        }
        return 0;
    });
    return sorted.slice(0, r.args.take).map((x) => rowOf(h, m, x, !live, live, r.args));
}
