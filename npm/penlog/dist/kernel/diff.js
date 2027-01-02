/**
 * What changed from one body to the next. A body is a tree that is never written over, as a persistent
 * data structure in a functional language: the next version is the old tree with a few branches put in, and all the rest is shared. A
 * diff is those branches.
 *
 *     { "@diff": {
 *         "put":    [ [path, value] ... ],                 a value set or added
 *         "cut":    [ path ... ],                          a key taken out
 *         "splice": [ [path, start, count, insert] ... ],  part of a text or a list replaced
 *         "cells":  [ [path, leaf, at, v] ... ]            leaves of a list of numbers replaced
 *     } }
 *
 * A path is the keys and places that lead to a value in the **old** body. No path leads to or through another, so the order
 * does not matter and each is applied by itself. In `cells` the list is cut into leaves of `leaf` numbers, `at` names those that
 * changed in rising order, and `v` has their new numbers one after another. So it is a sparse tensor: `v` is copied
 * to `at * leaf` and no digit is read. The body is plain JSON, and when it is sealed `at` and `v` become packed bytes as any long
 * list does, so the stored form has nothing new.
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
import { kindOf } from './content.js';
import { CELLS, hasWholeText, MOST_DEEP, plainCopy } from './tile.js';
/** Sizes of a leaf that a writer tries. A reader takes any. */
const LEAVES = [1, 4, 16, 64, 256];
/** A shorter list of numbers stays JSON in the seal, and a shorter text is as soon written whole. */
const LEAST = 16;
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const isPlace = (x) => Number.isSafeInteger(x) && x >= 0;
const isNumbers = (x) => Array.isArray(x) && x.every((y) => typeof y === 'number');
/** Whether a body holds only what changed. An app's own body never has this key alone. */
export const isDiff = (body) => isObj(body) && Object.hasOwn(body, '@diff') && Object.keys(body).length === 1;
/** Bytes of each number when packed, as the seal packs them. */
const widthOf = (xs) => CELLS[kindOf(xs) ?? 'f64'].BYTES_PER_ELEMENT;
/** About how many bytes a value takes in the seal. */
function sizeOf(x) {
    if (typeof x === 'string')
        return x.length + 2;
    if (typeof x === 'number')
        return String(x).length;
    if (Array.isArray(x)) {
        if (x.length >= LEAST && isNumbers(x))
            return x.length * widthOf(x) + 8;
        return x.reduce((n, y) => n + sizeOf(y) + 1, 2);
    }
    if (isObj(x))
        return Object.entries(x).reduce((n, [k, v]) => n + k.length + 4 + sizeOf(v), 2);
    return 4;
}
const pathSize = (path) => sizeOf(path) + 4;
/** Where two sequences stop being alike, from the front and from the back. */
function middle(a, b, same) {
    const most = Math.min(a.length, b.length);
    let front = 0;
    while (front < most && same(a[front], b[front]))
        front++;
    let back = 0;
    while (back < most - front && same(a[a.length - 1 - back], b[b.length - 1 - back]))
        back++;
    return { front, back };
}
const is = (x, y) => x === y;
export function alike(a, b) {
    if (a === b)
        return true;
    if (Array.isArray(a) && Array.isArray(b))
        return a.length === b.length && a.every((x, i) => alike(x, b[i]));
    if (!isObj(a) || !isObj(b))
        return false;
    const keys = Object.keys(a);
    return (keys.length === Object.keys(b).length &&
        keys.every((k) => Object.hasOwn(b, k) && alike(a[k], b[k])));
}
const isHigh = (code) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code) => code >= 0xdc00 && code <= 0xdfff;
/** Whether a text can be cut here without halving a character. */
const cutsWhole = (text, at) => at <= 0 || at >= text.length || !(isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at)));
function inText(a, b, path) {
    const whole = sizeOf(b);
    const put = { ops: [['put', path, b]], cost: pathSize(path) + whole, whole };
    if (Math.min(a.length, b.length) < LEAST)
        return put;
    let { front, back } = middle(a, b, is);
    while (!cutsWhole(a, front) || !cutsWhole(b, front))
        front--;
    while (!cutsWhole(a, a.length - back) || !cutsWhole(b, b.length - back))
        back--;
    const insert = b.slice(front, b.length - back);
    const cost = pathSize(path) + 12 + sizeOf(insert);
    return cost < put.cost
        ? { ops: [['splice', path, front, a.length - back - front, insert]], cost, whole }
        : put;
}
function splicedList(a, b, path, whole) {
    const { front, back } = middle(a, b, alike);
    const insert = b.slice(front, b.length - back);
    return {
        ops: [['splice', path, front, a.length - back - front, insert]],
        cost: pathSize(path) + 12 + sizeOf(insert),
        whole,
    };
}
/** The leaves that changed, in the size of leaf that takes the least room. */
function inNumbers(a, b, path, whole) {
    const changed = [];
    for (let i = 0; i < b.length; i++)
        if (a[i] !== b[i])
            changed.push(i);
    const width = widthOf(changed.map((i) => b[i]));
    let best = { cost: Infinity, leaf: 1, at: [] };
    for (const leaf of LEAVES) {
        const at = [];
        for (const i of changed) {
            const place = Math.floor(i / leaf);
            if (at[at.length - 1] !== place)
                at.push(place);
        }
        const cost = pathSize(path) + 16 + at.length * (widthOf(at) + leaf * width);
        if (cost < best.cost)
            best = { cost, leaf, at };
    }
    const { cost, leaf, at } = best;
    const v = at.flatMap((place) => b.slice(place * leaf, (place + 1) * leaf));
    return { ops: [['cells', path, leaf, at, v]], cost, whole };
}
const least = (...all) => all.reduce((x, y) => (y.cost < x.cost ? y : x));
function inList(a, b, path) {
    const whole = sizeOf(b);
    if (alike(a, b))
        return { ops: null, cost: 0, whole };
    const put = { ops: [['put', path, b]], cost: pathSize(path) + whole, whole };
    const splice = splicedList(a, b, path, whole);
    if (a.length !== b.length)
        return least(put, splice);
    if (b.length >= LEAST && isNumbers(a) && isNumbers(b))
        return least(put, splice, inNumbers(a, b, path, whole));
    return least(put, splice, joined(b.map((y, i) => changed(a[i], y, [...path, i])), [], whole));
}
/** What changed in the parts of a value, together. */
function joined(parts, more, whole) {
    return {
        ops: [...more, ...parts.flatMap((p) => p.ops ?? [])],
        cost: parts.reduce((n, p) => n + p.cost, 0) + more.reduce((n, op) => n + pathSize(op[1]), 0),
        whole,
    };
}
function changed(a, b, path) {
    if (typeof a === 'string' && typeof b === 'string' && a !== b)
        return inText(a, b, path);
    if (Array.isArray(a) && Array.isArray(b))
        return inList(a, b, path);
    if (!isObj(a) || !isObj(b)) {
        const whole = sizeOf(b);
        return a === b
            ? { ops: null, cost: 0, whole }
            : { ops: [['put', path, b]], cost: pathSize(path) + whole, whole };
    }
    const parts = Object.entries(b).map(([k, y]) => {
        if (Object.hasOwn(a, k))
            return changed(a[k], y, [...path, k]);
        const whole = sizeOf(y);
        const at = [...path, k];
        return { ops: [['put', at, y]], cost: pathSize(at) + whole, whole };
    });
    const cuts = Object.keys(a)
        .filter((k) => !Object.hasOwn(b, k))
        .map((k) => ['cut', [...path, k]]);
    const whole = sizeOf(b);
    const inside = joined(parts, cuts, whole);
    if (inside.ops?.length === 0)
        return { ops: null, cost: 0, whole };
    return least(inside, { ops: [['put', path, b]], cost: pathSize(path) + whole, whole });
}
/** A body as a tile gives it back, with its keys in order. */
export const normalBody = (body) => plainCopy(body) ?? JSON.parse(canonicalJson(body));
/**
 * What changed from `old` to `next`, or `null` when that takes as much room as `next` itself. Both are bodies, as an app
 * writes them. No change at all is a diff with no parts.
 */
export function diffOf(old, next) {
    const b = normalBody(next);
    const { ops, cost, whole } = changed(normalBody(old), b, []);
    const all = ops ?? [];
    // A change at the root is the whole body, unless the body is a text or a list.
    if (cost >= whole || all.some((op) => op[1].length === 0 && op[0] === 'put'))
        return null;
    const of = (name) => all.flatMap((op) => (op[0] === name ? [name === 'cut' ? op[1] : op.slice(1)] : []));
    const parts = ['put', 'cut', 'splice', 'cells']
        .map((name) => [name, of(name)])
        .filter(([, xs]) => xs.length > 0);
    return { '@diff': Object.fromEntries(parts) };
}
// Reading.
const refuse = (why) => {
    throw new PenError(`this is not a diff: ${why}`);
};
const isPath = (x) => Array.isArray(x) &&
    x.length <= MOST_DEEP &&
    x.every((step) => typeof step === 'string' || isPlace(step));
/** The parts of a diff that anyone can have written, or a `PenError`. Nothing is said of the body it belongs to. */
export function changesIn(body) {
    const parts = isDiff(body) ? body['@diff'] : refuse('it has no @diff');
    if (!isObj(parts))
        return refuse('its parts have no names');
    const known = ['put', 'cut', 'splice', 'cells'];
    for (const [name, xs] of Object.entries(parts))
        if (!known.includes(name) || !Array.isArray(xs))
            refuse(`${name} is not a part of one`);
    const of = (name) => Object.hasOwn(parts, name) ? parts[name] : [];
    const rows = (name, length) => of(name).map((x) => Array.isArray(x) && x.length === length
        ? x
        : refuse(`a ${name} has ${length} parts`));
    const [put, cut, splice, cells] = [
        rows('put', 2),
        of('cut'),
        rows('splice', 4),
        rows('cells', 4),
    ];
    for (const [, start, count, insert] of splice)
        if (!isPlace(start) ||
            !isPlace(count) ||
            !(typeof insert === 'string' || Array.isArray(insert)))
            refuse('a splice says where, how many and what');
    for (const [, leaf, at, v] of cells) {
        if (!isPlace(leaf) || leaf === 0 || !isNumbers(at) || !isNumbers(v))
            return refuse('cells say a leaf, places and numbers');
        if (!at.every((x, i) => isPlace(x) && (i === 0 || x > at[i - 1])))
            refuse('the places of cells rise');
        // Only the last leaf of a list can be cut short.
        if (v.length > at.length * leaf || v.length <= (at.length - 1) * leaf)
            if (at.length + v.length > 0)
                refuse('cells have a leaf of numbers for each place');
    }
    const paths = [...put, ...splice, ...cells].map(([p]) => p).concat(cut);
    const named = new Set();
    for (const path of paths) {
        if (!isPath(path))
            return refuse('a path is keys and places');
        const name = JSON.stringify(path);
        if (named.has(name))
            refuse('two changes are at one path');
        named.add(name);
    }
    for (const path of paths)
        for (let n = 0; n < path.length; n++)
            if (named.has(JSON.stringify(path.slice(0, n))))
                refuse('one change lies inside another');
    for (const path of [...put.map(([p]) => p), ...cut])
        if (path.length === 0)
            refuse('a body that is put whole is no diff');
    return { put, cut, splice, cells };
}
const GONE = Symbol('gone');
function spliced(old, start, count, insert) {
    const end = start + count;
    if (typeof old === 'string' && typeof insert === 'string') {
        if (end > old.length || !cutsWhole(old, start) || !cutsWhole(old, end))
            return refuse('a splice lies outside its text');
        return old.slice(0, start) + insert + old.slice(end);
    }
    if (!Array.isArray(old) || !Array.isArray(insert) || end > old.length)
        return refuse('a splice lies outside its list');
    return old
        .slice(0, start)
        .concat(insert, old.slice(end));
}
/** Whether these leaves lie in a list of this length, with a number for each place in them. */
export function inListOf(length, leaf, at, v) {
    const last = at[at.length - 1];
    if (last === undefined)
        return v.length === 0;
    const short = Math.max((last + 1) * leaf - length, 0);
    return short < leaf && v.length === at.length * leaf - short;
}
function withLeaves(old, leaf, at, v) {
    if (!isNumbers(old))
        return refuse('cells are of a list of numbers');
    if (!inListOf(old.length, leaf, at, v))
        return refuse('cells lie outside their list');
    const out = old.slice();
    let from = 0;
    for (const place of at) {
        const end = Math.min((place + 1) * leaf, out.length);
        for (let i = place * leaf; i < end; i++)
            out[i] = v[from++];
    }
    return out;
}
/** The value with the changes of a branch. What they do not touch is the same object as before. */
function grown(old, branch, there) {
    if (branch.change)
        return branch.change(old, there);
    if (Array.isArray(old)) {
        const out = old.slice();
        for (const [at, b] of branch.under) {
            if (typeof at !== 'number' || at >= old.length)
                return refuse('a place is not in its list');
            const value = grown(old[at], b, true);
            out[at] = value === GONE ? refuse('only a key is cut') : value;
        }
        return out;
    }
    if (!isObj(old))
        return refuse('a path leads nowhere');
    const all = new Map(Object.entries(old));
    let added = false;
    for (const [key, b] of branch.under) {
        if (typeof key !== 'string')
            return refuse('a place is not a key');
        const had = all.has(key);
        const value = grown(all.get(key), b, had);
        if (value === GONE)
            all.delete(key);
        else
            all.set(key, value);
        added ||= !had;
    }
    const entries = [...all];
    if (added)
        entries.sort(([a], [b]) => (a < b ? -1 : 1));
    return Object.fromEntries(entries);
}
const isShallow = (x, left) => typeof x !== 'object' ||
    x === null ||
    (left > 0 && Object.values(x).every((y) => isShallow(y, left - 1)));
/**
 * The next body, from the one that the diff was made of. `old` is left as it was, and the two share all that did not
 * change. A diff that is not one, or is of another body, is a `PenError` where that can be told.
 */
export function withDiff(old, diff) {
    const { put, cut, splice, cells } = changesIn(diff);
    const root = { under: new Map() };
    const add = (path, change) => {
        let at = root;
        for (const step of path) {
            let next = at.under.get(step);
            if (!next)
                at.under.set(step, (next = { under: new Map() }));
            at = next;
        }
        at.change = change;
    };
    for (const [path, value] of put)
        add(path, () => value);
    for (const path of cut)
        add(path, (_, there) => (there ? GONE : refuse('no such key to cut')));
    for (const [path, start, count, insert] of splice)
        add(path, (was) => spliced(was, start, count, insert));
    for (const [path, leaf, at, v] of cells)
        add(path, (was) => withLeaves(was, leaf, at, v));
    const next = root.change || root.under.size > 0 ? grown(old, root, true) : old;
    // What a tile would refuse is no body, however it was put together.
    if (!isShallow(next, MOST_DEEP) || !hasWholeText(diff))
        return refuse('its body could not be kept');
    return next;
}
