/**
 * **Payload evolution as lenses on a version graph** (ADR-02 §4 as amended 2026-11-04 and
 * 2026-11-28; ADR-37 §12 as amended 2026-11-28, rules L2 and L3; PLAN M30-5, M64-1). A kind's
 * payload carries a version in `v`, and a payload with none is version 1. A version change ships as
 * a lens: an **upgrade** (total) and a **downgrade** back, and what the downgrade loses is named. A
 * lossless lens passes both round trips; a lossy one says so and may carry a `restore`, which takes
 * a payload written at the older version over a row of the newer one and brings back what the
 * older writer could not see (GetPut and PutGet, Foster et al. 2007). The laws are property tests
 * (`@cosys/record/testing/lens-laws`).
 *
 * The versions of a kind form a **graph** (L3, call S2): nodes are versions and each lens is an
 * edge between two. `registerMigration` is the edge from `to - 1` to `to`, as it always was;
 * `registerLens` adds any other. A payload goes from one version to another along the shortest
 * route, and any two routes between the same versions must give the same payload, which
 * `lenses:check` holds the registered graph to.
 *
 * The sender applies the downgrades as a view for a peer on an older version (`@cosys/peer`'s
 * `downgradeView`), so a field ships before every phone has updated, and no column changes:
 * `entries` is never rebuilt. A row whose payload a signature covers is never brought down (L1).
 *
 * A peer says which versions it reads when it opens a session (`payloadVersions` in its cursors);
 * a peer that does not say, or is reached only through the mailbox, reads version 1.
 *
 * @module
 */
import { sharedMap } from './shared.js';
/** A lens is lossless when its downgrade loses nothing; a lossless lens passes both round trips. */
export function isLossless(lens) {
    return lens.loses.length === 0;
}
const graphs = sharedMap('lenses', () => []);
function edgesOf(kind) {
    return graphs.get(kind) ?? [];
}
/**
 * Adds an edge to a kind's version graph. The two ends differ, and a second lens between the same
 * two versions is refused unless it is the same one, registered again by a second import.
 */
export function registerLens(edge) {
    if (edge.from === edge.to || edge.from < 1 || edge.to < 1) {
        throw new Error(`${edge.kind}: a lens joins two versions from 1 up, not ${edge.from} and ${edge.to}`);
    }
    const known = edgesOf(edge.kind);
    const same = known.find((e) => (e.from === edge.from && e.to === edge.to) || (e.from === edge.to && e.to === edge.from));
    if (same !== undefined) {
        if (same === edge)
            return;
        throw new Error(`${edge.kind} already has a lens between ${edge.from} and ${edge.to}`);
    }
    graphs.set(edge.kind, [...known, edge]);
}
/** Registers a kind's next pair; pairs arrive in order, starting at version 2. */
export function registerMigration(pair) {
    const known = edgesOf(pair.kind);
    if (known.some((e) => e.from === pair.to - 1 && e.to === pair.to))
        return; // a second import
    const expected = currentVersion(pair.kind) + 1;
    if (pair.to !== expected)
        throw new Error(`${pair.kind}'s next version is ${expected}, not ${pair.to}`);
    registerLens({ ...pair, from: pair.to - 1 });
}
/** The newest version a kind's payloads come in, 1 for a kind that has never changed. */
export function currentVersion(kind) {
    return edgesOf(kind).reduce((top, e) => Math.max(top, e.from, e.to), 1);
}
/** Every kind that has changed, with its newest version: what a peer says it reads. */
export function readVersions() {
    return Object.fromEntries([...graphs.keys()].map((kind) => [kind, currentVersion(kind)]));
}
/** Every kind's edges, for the laws and `lenses:check`. */
export function lensGraph() {
    return graphs;
}
/** A payload's version: its `v`, or 1. */
export function versionOf(payload) {
    return typeof payload.v === 'number' && Number.isInteger(payload.v) && payload.v >= 1
        ? payload.v
        : 1;
}
/** The payload `step` gives `payload`. */
export function applyStep(step, payload) {
    return step.forward ? step.edge.upgrade(payload) : step.edge.downgrade(payload);
}
/**
 * The shortest route between two versions of a kind, in steps, or `null` when none joins them.
 * Among routes of one length the first found in registration order is taken, so the route is the
 * same on every device that registered the same lenses.
 */
export function routeBetween(kind, from, to) {
    if (from === to)
        return [];
    const seen = new Map([[from, []]]);
    let frontier = [from];
    while (frontier.length > 0) {
        const next = [];
        for (const at of frontier) {
            for (const edge of edgesOf(kind)) {
                const step = edge.from === at
                    ? { edge, forward: true }
                    : edge.to === at
                        ? { edge, forward: false }
                        : null;
                if (step === null)
                    continue;
                const there = step.forward ? edge.to : edge.from;
                if (seen.has(there))
                    continue;
                const route = [...seen.get(at), step];
                if (there === to)
                    return route;
                seen.set(there, route);
                next.push(there);
            }
        }
        frontier = next;
    }
    return null;
}
/** `payload` brought along `route`. */
export function alongRoute(route, payload) {
    return route.reduce((out, step) => applyStep(step, out), payload);
}
/** `payload` brought up to its kind's newest version, or left as it is when no route reaches it. */
export function upgradeToCurrent(kind, payload) {
    const route = routeBetween(kind, versionOf(payload), currentVersion(kind));
    return route === null ? payload : alongRoute(route, payload);
}
/**
 * `payload` brought down to `version`, or `null` when the kind has no route to get there (a
 * version newer than this build knows of). A payload already at or below `version` is left alone.
 */
export function downgradeTo(kind, payload, version) {
    const target = Math.max(1, version);
    if (versionOf(payload) <= target)
        return payload;
    const route = routeBetween(kind, versionOf(payload), target);
    return route === null ? null : alongRoute(route, payload);
}
