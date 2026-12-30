/**
 * The engine: runs a request for a key over a store.
 *
 * Each request is parsed, then access-checked, then run on one of two sides. A monotone read
 * answers at once and its answer stands. Any other read answers under a signed commitment, or defers
 * and names the commitment it waits for, or, when asked, answers `as-held` and says so. Writes only
 * append, so they never wait; what a unique field or a bound makes of them is settled when read.
 *
 * @module
 */
import { check, conceptKey, EPOCH, GRANT, targets, PenError, PenLog, } from '@cosys/meta';
import { conceptsRead, covers, needOf, scopeOf, } from './calm.js';
import { ballotOf, commitmentRefusal, conflicts, counting, rulesOf, scopeOfClose, signersOf, subjectOf, } from './commitment.js';
import { aggregates, asksFor, evaluate, Held, isClosed, isRow, matching, pairOf, rowOf, } from './evaluate.js';
import { canonicalJson } from './json.js';
import { ALL, EVERYTHING, parseRequest, RequestError, } from './request.js';
import { ATTEST, bodyRefusal, COMMITMENT, hasLater, isVersioned, modelOf, SchemaError, } from './schema.js';
import { storeOf } from './store.js';
/**
 * The access check of `@cosys/meta` over a log of grants, `read` and `write` being relations of the entity. The log is one in memory, or a
 * store or an open PenLog, such as the one the records are in. It is read at each call, so a grant or its retraction
 * counts as soon as it is held.
 */
export const tupleAccess = (grants, namespace) => {
    const held = async () => {
        if (typeof grants === 'function')
            return grants();
        const found = await storeOf(grants).scan({ concepts: [GRANT, EPOCH] });
        return PenLog.of(found.filter((r) => r.entity !== ''));
    };
    return {
        may: async (key, ability, entity, asOf) => check(await held(), namespace, key, ability, entity, asOf === undefined ? {} : { asOf }),
    };
};
const refuse = (code, reason) => ({ kind: 'refusal', code, reason });
/** Answers requests over a store. Each is checked against the schema and the access rule before anything is read or written. */
export class Engine {
    schema;
    o;
    store;
    /** Concept key (`reading@1`) to its name in the schema. */
    names;
    last = Number.NEGATIVE_INFINITY;
    queue = Promise.resolve();
    /** What was loaded last, by its concepts. */
    kept = new Map();
    /** The same for reads of a few entities, while the rest of their concepts is not loaded. */
    keptFew = new Map();
    digests = new WeakMap();
    /** Counts the times that content was taken away. */
    losses = 0;
    /** Told of this engine's own writes, where the store tells of none. */
    watchers = new Set();
    constructor(options) {
        this.o = options;
        this.store = storeOf(options.store);
        this.schema = options.schema;
        if (this.store.endsAtRequest)
            for (const [name, m] of Object.entries(options.schema))
                if (m.delete === true)
                    throw new SchemaError(`${name}: PenLog ends a record only at a request, so delete names its concept, such as deletionRequest`);
        this.store.onLost?.(() => {
            this.losses++;
            this.kept.clear();
            this.keptFew.clear();
        });
        this.names = new Map(Object.entries(options.schema).map(([n, m]) => [conceptKey(m.concept), n]));
    }
    /** Calls `changed` after each change to the records, and gives a function that stops it. */
    onChange(changed) {
        if (this.store.onChange)
            return this.store.onChange(changed);
        this.watchers.add(changed);
        return () => void this.watchers.delete(changed);
    }
    /** Runs a request, given as JSON, for `key`. Never throws for what a caller sent. */
    async run(key, json) {
        let r;
        try {
            r = parseRequest(this.schema, json);
            switch (r.op) {
                case 'create':
                    return await this.create(key, r.concept, r.args);
                case 'update':
                    return await this.update(key, r.concept, r.args);
                case 'updateMany':
                    return await this.updateMany(key, r.concept, r.args);
                case 'upsert':
                    return await this.upsert(key, r.concept, r.args);
                case 'delete':
                    return await this.end(key, r.concept, r.args);
                default:
                    return await this.read(key, r, needOf(this.schema, r));
            }
        }
        catch (e) {
            if (e instanceof RequestError)
                return refuse('bad-request', e.message);
            throw e;
        }
    }
    // Reads.
    async read(key, r, need) {
        if (r.args.asHeld)
            return this.asHeld(key, r, need);
        if (r.op !== 'findUnique' && r.args.under !== undefined)
            return this.underClose(key, r, r.args.under);
        if (need.standing === 'free') {
            const held = await this.gather(key, r);
            return {
                kind: 'response',
                standing: 'settled',
                value: evaluate(held, r, true),
                ...behind(held),
            };
        }
        switch (need.kind) {
            case 'choose':
                return this.chosen(key, r, need.why);
            case 'order':
                return this.ordered(key, r, need.why);
            case 'close':
                return this.defer(await this.proposeClose(key, scopeOf(this.schema, r)), need.why);
        }
    }
    /** Names a set of records. The set that was read before is named once. */
    digestOf(records) {
        const had = this.digests.get(records);
        if (had !== undefined)
            return had;
        const ids = records.map((x) => x.id).sort();
        const digest = this.o.hash(ids.join('\n'));
        this.digests.set(records, digest);
        return digest;
    }
    cutOf(from) {
        const digestOf = (records) => this.digestOf(records);
        return {
            size: from instanceof Held ? from.count : from.length,
            // Naming the set takes all of it, so that is done for whoever looks.
            get digest() {
                return digestOf(from instanceof Held ? from.seen : from);
            },
        };
    }
    async asHeld(key, r, need) {
        const respond = (value, from) => ({
            kind: 'response',
            standing: 'as-held',
            value,
            cut: this.cutOf(from),
            ...(from instanceof Held && behind(from)),
        });
        if (need.standing === 'commitment' && need.kind === 'order') {
            const a = r;
            const entity = a.args.where?.['entity'];
            const records = await this.readable(key, await this.entries(a.concept, entity));
            const ballot = await this.ballot(`order:${canonicalJson([a.concept, entity])}`);
            return respond(this.replay(a, records, this.nextOrder(ballot, records)), records);
        }
        if (need.standing === 'commitment' && need.kind === 'choose') {
            const { claims, m, held } = await this.claims(key, r);
            const first = claims[0];
            return respond(first ? rowOf(held, m, first, true, false) : null, held);
        }
        const held = await this.gather(key, r);
        return respond(evaluate(held, r, false), held);
    }
    async underClose(key, r, name) {
        const subject = `close:${name}`;
        const found = this.settledBy(await this.ballot(subject));
        const scope = scopeOf(this.schema, r);
        if (found === null)
            return this.defer(await this.proposeClose(key, scope, name), `${name} is not closed yet`);
        if ('kind' in found)
            return found;
        const body = found.body;
        if (!covers(scopeOfClose(body), scope))
            return refuse('outside-close', `${name} closes less than this reads`);
        const cut = await this.store.scan({ ids: body.cut });
        if (cut.length < body.cut.length)
            return this.missing(body.cut, cut);
        const records = cut.filter((x) => this.inScope(scope, x));
        const reads = conceptsRead(this.schema, r);
        const shown = (x) => isRow(x) && reads.has(this.names.get(x.concept));
        // The answer stays exact without what a closed record held, unless the read shows its concept.
        if (!(await this.isWhole(key, scope, records)) || records.some((x) => isClosed(x) && shown(x)))
            return refuse('not-allowed', `${name} covers records this key may not read`);
        const held = await this.held(key, records, r.args.asOf);
        return {
            kind: 'response',
            standing: 'settled',
            value: evaluate(held, r, false),
            ...behind(held),
            under: { kind: 'close', subject, commitment: found.id },
        };
    }
    async chosen(key, r, why) {
        const [field, value] = Object.entries(r.args.where)[0];
        const subject = subjectOf({ kind: 'choose', concept: r.concept, field, value, winner: '' });
        const found = this.settledBy(await this.ballot(subject));
        if (found === null) {
            const { claims } = await this.claims(key, r);
            const winner = claims[0]?.id;
            const proposal = winner === undefined ? null : { kind: 'choose', concept: r.concept, field, value, winner };
            return this.defer({ subject, proposal, concepts: [r.concept] }, why);
        }
        if ('kind' in found)
            return found;
        const body = found.body;
        const m = modelOf(this.schema, r.concept);
        const near = await this.withLater(await this.store.scan({ ids: [body.winner] }));
        const winner = near.find((x) => x.id === body.winner);
        if (!winner)
            return { kind: 'deferral', needs: 'records', missing: [body.winner] };
        if (isClosed(winner) || !(await this.o.access.may(key, 'read', winner.entity)))
            return refuse('not-allowed', 'the record chosen is one this key may not read');
        const held = await this.held(key, near);
        return {
            kind: 'response',
            standing: 'settled',
            value: rowOf(held, m, winner, true, false),
            ...behind(held),
            under: { kind: 'choose', subject, commitment: found.id },
        };
    }
    async ordered(key, r, why) {
        const entity = r.args.where?.['entity'];
        if (!(await this.o.access.may(key, 'read', entity)))
            return refuse('not-allowed', `this key may not read ${entity}`);
        const subject = subjectOf({ kind: 'order', concept: r.concept, entity, cut: [] });
        const ballot = await this.ballot(subject);
        const found = this.settledBy(ballot);
        if (found === null) {
            const cut = this.nextOrder(ballot, await this.entries(r.concept, entity));
            const proposal = cut.length === 0 ? null : { kind: 'order', concept: r.concept, entity, cut };
            return this.defer({ subject, proposal, concepts: [r.concept] }, why);
        }
        if ('kind' in found)
            return found;
        const { cut } = found.body;
        const records = await this.store.scan({ ids: cut });
        if (records.length < cut.length)
            return this.missing(cut, records);
        if (records.some(isClosed))
            return refuse('not-allowed', 'the order covers records that are closed here');
        return {
            kind: 'response',
            standing: 'settled',
            value: this.replay(r, records, cut),
            under: { kind: 'order', subject, commitment: found.id },
        };
    }
    /** Applies entries in order, passing over one that would take the sum below its bound. */
    replay(r, records, cut) {
        const m = modelOf(this.schema, r.concept);
        const { field, min } = m.bound;
        const byId = new Map(records.map((x) => [x.id, x]));
        const counted = [];
        const passedOver = [];
        let sum = 0;
        for (const id of cut) {
            const x = byId.get(id);
            if (!x)
                continue;
            const next = sum + x.body[field];
            if (next < min)
                passedOver.push(id);
            else {
                sum = next;
                counted.push(x);
            }
        }
        return { ...aggregates(m, counted, r.args, false), passedOver };
    }
    /** The order a signer could commit next: the longest order anyone attested to, then the rest. */
    nextOrder(ballot, entries) {
        const cuts = ballot.attests.map((a) => a.body.cut);
        const longest = cuts.reduce((a, b) => (b.length > a.length ? b : a), []);
        const rest = new Held(this.schema, entries).records.filter((x) => !longest.includes(x.id));
        return [...longest, ...rest.map((x) => x.id)];
    }
    entries(concept, entity) {
        const m = modelOf(this.schema, concept);
        return this.store.scan({ concepts: [conceptKey(m.concept)], entities: [entity] });
    }
    /** The live records claiming a unique value, earliest first. */
    async claims(key, r) {
        const [field, value] = Object.entries(r.args.where)[0];
        const m = modelOf(this.schema, r.concept);
        const all = await this.store.scan({ concepts: [conceptKey(m.concept)] });
        const held = await this.held(key, await this.withLater(all, all));
        const claims = held
            .rows(m)
            .filter((x) => held.isLive(x) && x.body[field] === value);
        return { claims, m, held };
    }
    async proposeClose(key, scope, name) {
        const records = await this.withClosed(scope, await this.inScopeHeld(scope));
        // Only what the key may read, and the closed records behind it: a name that moved with the rest would tell when a
        // record it may not read arrived.
        const { seen } = await this.held(key, records);
        const cut = seen.map((x) => x.id).sort();
        // Unnamed, a close is named by what it closes, so two devices holding the same records agree.
        const named = name ?? this.o.hash(canonicalJson([scope, cut]));
        const whole = await this.isWhole(key, scope, records);
        return {
            subject: `close:${named}`,
            proposal: whole ? { kind: 'close', name: named, ...scope, cut } : null,
            concepts: scope.concepts,
        };
    }
    defer(d, why) {
        const without = d.concepts.find((c) => !modelOf(this.schema, c)?.seal);
        const seal = modelOf(this.schema, d.concepts[0])?.seal;
        if (without !== undefined || !seal)
            return refuse('no-seal-rule', `${why}, and ${without} names no one to settle it: give it a seal, or ask versions: 'all' or asHeld`);
        return {
            kind: 'deferral',
            needs: d.subject.slice(0, d.subject.indexOf(':')),
            why,
            awaits: d.subject,
            seal: seal.kind,
            proposal: d.proposal,
        };
    }
    missing(cut, held) {
        const have = new Set(held.map((x) => x.id));
        return { kind: 'deferral', needs: 'records', missing: cut.filter((id) => !have.has(id)) };
    }
    /** The commitment that settles a subject, `null` when none counts yet. */
    settledBy(ballot) {
        const [first, ...rest] = counting(this.schema, ballot);
        if (!first)
            return null;
        const other = rest.find((c) => conflicts(c.body, first.body));
        return other
            ? refuse('conflicting-commitments', `${first.id} and ${other.id} both count: a signer signed both`)
            : first;
    }
    async ballot(subject) {
        return ballotOf(await this.store.scan({ concepts: [COMMITMENT, ATTEST], entities: [subject] }));
    }
    inScope(scope, r) {
        const name = this.names.get(r.concept);
        return (name !== undefined &&
            scope.concepts.includes(name) &&
            // Of a closed record nobody can tell, so it is kept and the read decides.
            (scope.entities === null || isClosed(r) || scope.entities.includes(r.entity)));
    }
    inScopeHeld(scope) {
        return this.store.scan({
            concepts: scope.concepts.map((c) => conceptKey(modelOf(this.schema, c).concept)),
            ...(scope.entities ? { entities: scope.entities } : {}),
        });
    }
    /** The records a key may read. Access is judged now, never at a time the asker names. */
    async readable(key, records) {
        // A record without an entity is one this device cannot open, so it says nothing to anybody here.
        const may = new Map([['', false]]);
        for (const { entity } of records)
            if (!may.has(entity))
                may.set(entity, await this.o.access.may(key, 'read', entity));
        return records.filter((r) => may.get(r.entity));
    }
    /**
     * The records a key may read, and the closed ones, whose refs still count. Nobody here can tell what a closed one was about,
     * so it replaces or ends a record only when its author might write about that record's entity at the time, and a closed
     * request asks for a record on the same terms. Each pair is judged by itself: one that is void takes nothing from the rest.
     */
    held(key, records, asOf) {
        return this.judge(key, new Loaded(records), asOf);
    }
    /** What was loaded, as this key may read it now. Access is asked each time, and what was made before is used again when it says the same. */
    async judge(key, loaded, asOf) {
        const { access } = this.o;
        const refused = new Set();
        for (const [at, entity] of loaded.entities.entries())
            if (!(await access.may(key, 'read', entity)))
                refused.add(at);
        const known = new Map();
        const without = new Set();
        for (const [at, { author, stamp, entity }] of loaded.behind.entries()) {
            const asked = canonicalJson([author, entity, stamp]);
            const said = known.get(asked) ?? (await access.may(author, 'write', entity, stamp));
            known.set(asked, said);
            if (!said)
                without.add(at);
        }
        return loaded.under({ asOf, refused, without }, this.schema);
    }
    /** The records of a scope, kept from one read to the next for as long as the store says that nothing changed. */
    async load(scope) {
        const read = async () => new Loaded(await this.withClosed(scope, await this.inScopeHeld(scope)));
        if (!this.store.mark)
            return read();
        const whole = canonicalJson(scope.concepts);
        // Asked before the records are read, so a write in between makes the next read load them again.
        const mark = await this.store.mark();
        // What is read for a few entities is few records, and is found by them unless the rest is here already.
        const few = scope.entities !== null && !this.kept.has(whole);
        const [kept, most] = few ? [this.keptFew, KEPT_FEW] : [this.kept, KEPT];
        const name = few ? canonicalJson([scope.concepts, scope.entities]) : whole;
        const { losses } = this;
        const had = kept.get(name);
        let loaded = had?.mark === mark ? had.loaded : null;
        if (had && !loaded) {
            const added = await this.store.addedSince?.(had.mark);
            const keys = new Set(scope.concepts.map((c) => conceptKey(modelOf(this.schema, c).concept)));
            const came = losses === this.losses && added?.filter((x) => keys.has(x.concept));
            if (came)
                loaded = few ? await this.joined(scope, had.loaded, came) : had.loaded.with(came);
        }
        if (!loaded && scope.entities && !few) {
            // It cannot be added to, and reading all of it takes longer than what is asked for.
            this.kept.delete(whole);
            return this.load(scope);
        }
        loaded ??= await read();
        kept.delete(name);
        // A record that waits for its key may open without a new mark, where another program brings the key.
        if (losses === this.losses && !loaded.waits) {
            kept.set(name, { mark, loaded });
            for (const oldest of [...kept.keys()].slice(0, -most))
                kept.delete(oldest);
        }
        return scope.entities && !few ? loaded.of(scope.entities) : loaded;
    }
    /**
     * What was read for a few entities, with what came for them since. `null` where a closed record may have a say in it: nobody can
     * tell what that is about but by what it names, so the store is asked for everything again.
     */
    async joined(scope, loaded, came) {
        if (loaded.hasClosed || came.some(isClosed))
            return null;
        const own = came.filter((x) => this.inScope(scope, x));
        if (own.length === 0)
            return loaded;
        // One that was held before may name what came only now, or be a request that it answers.
        const naming = await this.store.scan({ targets: own.map((x) => x.id) });
        const near = await this.withLater(own, [...own, ...naming]);
        return near.some(isClosed) ? null : loaded.with(own);
    }
    /** Whether a key may read all of these, or could not learn more: a closed deletion or request says all it has to in its refs. */
    async isWhole(key, scope, records) {
        const requests = scope.concepts.flatMap((c) => {
            const asked = modelOf(this.schema, c)?.delete;
            return typeof asked === 'string' ? [asked] : [];
        });
        const enough = records.filter((x) => isClosed(x) && (!isRow(x) || requests.includes(this.names.get(x.concept))));
        return (await this.readable(key, records)).length + enough.length === records.length;
    }
    /** What was found by entity, with the closed records that replace or end it: they have no entity to be found by. */
    async withClosed(scope, records) {
        if (scope.entities === null ||
            !scope.concepts.some((c) => hasLater(modelOf(this.schema, c))))
            return records;
        const all = await this.withLater(records);
        return all.filter((x) => isClosed(x) || this.inScope(scope, x));
    }
    /** The records a read can depend on, those the key may not read left out before anything is computed. */
    async gather(key, r) {
        const asOf = r.op === 'findUnique' ? undefined : r.args.asOf;
        if (r.op === 'findUnique') {
            const near = await this.withLater(await this.store.scan({ ids: [r.args.where['id']] }));
            return await this.held(key, near);
        }
        const scope = scopeOf(this.schema, r);
        return this.judge(key, await this.load(scope), asOf);
    }
    /** Records with the ones that replace or end them, and the requests those answer. `after` is given when it is held already. */
    async withLater(records, after) {
        const later = after ?? (await this.store.scan({ targets: records.map((x) => x.id) }));
        const ids = later.flatMap((x) => targets(x, 'answers'));
        const requests = ids.length > 0 ? await this.store.scan({ ids }) : [];
        return [...new Map([...records, ...later, ...requests].map((x) => [x.id, x])).values()];
    }
    // Writes. One at a time, so a stamp is never reused and a signer never signs two sides at once.
    alone(work) {
        const next = this.queue.then(work, work);
        this.queue = next.catch(() => undefined);
        return next;
    }
    stamp() {
        this.last = Math.max(this.o.now(), this.last + 1);
        return this.last;
    }
    /** The id a record's content gives it. */
    idOf(r) {
        const { concept, author, stamp, entity, refs, body } = r;
        return this.o.hash(canonicalJson({ concept, author, stamp, entity, refs, body }));
    }
    /** Why this key cannot write in this store, or `null`. A record is signed by the key that writes it, and by no other. */
    writerRefusal(key) {
        const { signs } = this.store;
        return signs && signs.author !== key
            ? refuse('not-allowed', signs.author === null
                ? 'nobody can write in this log here'
                : 'this log is signed by another key')
            : null;
    }
    async append(records) {
        await this.store.append(records);
        for (const changed of this.watchers)
            changed();
    }
    async write(content) {
        return (await this.writeAll([content]))[0];
    }
    /** Adds records of one concept in one call to the store. Where it fails having kept some, `kept` is told which. */
    async writeAll(contents, kept) {
        if (contents.length === 0)
            return [];
        const stamped = contents.map((x) => ({ ...x, stamp: this.stamp() }));
        const { signs } = this.store;
        const { concept } = stamped[0];
        if (signs && concept !== COMMITMENT && concept !== ATTEST)
            return signs.add(stamped.map(({ author: _, ...said }) => said));
        const records = stamped.map((x) => ({ id: this.idOf(x), ...x }));
        try {
            await this.append(records);
        }
        catch (e) {
            const held = kept && (await this.store.scan({ ids: records.map((x) => x.id) }));
            if (!held?.length)
                throw e;
            for (const changed of this.watchers)
                changed();
            kept?.(held);
        }
        return records;
    }
    effect(concept, r) {
        const m = modelOf(this.schema, concept);
        const body = (r.body ?? {});
        return {
            kind: 'effect',
            record: r,
            value: rowOf(new Held(this.schema, [r]), m, r, false),
            awaits: isRow(r)
                ? [
                    ...(m.unique ?? [])
                        .filter((f) => body[f] !== undefined)
                        .map((field) => subjectOf({
                        kind: 'choose',
                        concept,
                        field,
                        value: body[field],
                        winner: '',
                    })),
                    ...(m.bound ? [subjectOf({ kind: 'order', concept, entity: r.entity, cut: [] })] : []),
                ]
                : [],
        };
    }
    create(key, concept, a) {
        return this.alone(async () => {
            const m = modelOf(this.schema, concept);
            const { entity, asks, ...rest } = a.data;
            // On another concept a field may have that name.
            const data = m.asks || asks === undefined ? rest : { ...rest, asks };
            const other = this.writerRefusal(key);
            if (other)
                return other;
            if (!(await this.o.access.may(key, 'write', entity)))
                return refuse('not-allowed', `this key may not write ${entity}`);
            const { body, refs } = split(m, data);
            if (m.asks)
                for (const target of asks === EVERYTHING ? [ALL] : asks)
                    refs.push({ role: 'asks', target });
            const why = bodyRefusal(m, body);
            if (why)
                return refuse('bad-request', `args.data: ${why}`);
            return this.effect(concept, await this.write({ concept: conceptKey(m.concept), author: key, entity, refs, body }));
        });
    }
    update(key, concept, a) {
        return this.alone(async () => {
            const m = modelOf(this.schema, concept);
            const ids = [...new Set([a.where.id, ...(a.where.alsoReplaces ?? [])])];
            const found = await this.rowsToChange(key, m, ids);
            if ('kind' in found)
                return found;
            const base = found[0];
            if (found.some((x) => x.entity !== base.entity))
                return refuse('bad-request', 'args.where: the records are about different entities');
            const next = versionOf(m, key, base, ids, a.data);
            return 'kind' in next ? next : this.effect(concept, await this.write(next));
        });
    }
    /** Every one is judged before the first is written, and one that is refused refuses them all. */
    updateMany(key, concept, { where = {}, data }) {
        return this.alone(async () => {
            const m = modelOf(this.schema, concept);
            const other = this.writerRefusal(key);
            if (other)
                return other;
            const held = await this.gather(key, { op: 'findMany', concept, args: { where } });
            // One for each, so that where an entity has two current versions it still has two.
            const current = matching(held, m, where, true);
            const next = [];
            const may = new Map();
            for (const base of current) {
                const { entity } = base;
                if (!may.has(entity))
                    may.set(entity, await this.o.access.may(key, 'write', entity));
                if (!may.get(entity))
                    return refuse('not-allowed', `this key may not write ${entity}`);
                const made = versionOf(m, key, base, [base.id], data);
                if ('kind' in made)
                    return made;
                next.push(made);
            }
            let some;
            const all = await this.writeAll(next, (kept) => {
                some = new Set(kept.map((x) => x.id));
            });
            const pairs = all.map((r, i) => ({ id: r.id, replaces: current[i].id }));
            const isIn = (id) => some?.has(id) ?? true;
            return {
                kind: 'effects',
                standing: 'as-held',
                records: all.filter((r) => isIn(r.id)),
                value: pairs.filter((x) => isIn(x.id)),
                cut: this.cutOf(held),
                ...behind(held),
                ...(some && { unwritten: pairs.filter((x) => !isIn(x.id)).map((x) => x.replaces) }),
            };
        });
    }
    upsert(key, concept, { where: { entity }, create, update }) {
        return this.alone(async () => {
            const m = modelOf(this.schema, concept);
            const other = this.writerRefusal(key);
            if (other)
                return other;
            // Which of the two it does tells whether something is held, so only a key that may read it is answered.
            for (const ability of ['read', 'write'])
                if (!(await this.o.access.may(key, ability, entity)))
                    return refuse('not-allowed', `this key may not ${ability} ${entity}`);
            const { body, refs } = split(m, create);
            const why = bodyRefusal(m, body);
            if (why)
                return refuse('bad-request', `args.create: ${why}`);
            const held = await this.gather(key, { op: 'findMany', concept, args: { where: { entity } } });
            const rows = matching(held, m, { entity }, false);
            const current = rows.filter((x) => held.isLive(x));
            const [base, ...more] = current;
            if (more.length > 0)
                return refuse('forked', `${entity} has ${current.length} current versions: ${current.map((x) => x.id).join(', ')}. Update one, and name the others in alsoReplaces`);
            if (!base) {
                const no = goneRefusal(held, m, entity, rows);
                if (no)
                    return no;
            }
            const next = base
                ? versionOf(m, key, base, [base.id], update)
                : { concept: conceptKey(m.concept), author: key, entity, refs, body };
            if ('kind' in next)
                return next;
            const effect = this.effect(concept, await this.write(next));
            if (effect.kind === 'refusal')
                return effect;
            return {
                ...effect,
                standing: 'as-held',
                did: base ? 'update' : 'create',
                cut: this.cutOf(held),
                ...behind(held),
            };
        });
    }
    end(key, concept, { where: { id }, request }) {
        return this.alone(async () => {
            const m = modelOf(this.schema, concept);
            const found = await this.rowsToChange(key, m, [id]);
            if ('kind' in found)
                return found;
            const { concept: c, entity } = found[0];
            const refs = [{ role: 'retracts', target: id }];
            if (typeof m.delete === 'string') {
                const asked = conceptKey(modelOf(this.schema, m.delete).concept);
                const [r] = await this.store.scan({ ids: [request] });
                if (r?.concept !== asked || r.entity !== entity)
                    return refuse('not-held', `no ${m.delete} about ${entity} is held: ${request}`);
                if (!asksFor(r, found[0]))
                    return refuse('not-allowed', `the ${m.delete} does not ask for this record: ${id}`);
                refs.push({ role: 'answers', target: r.id });
            }
            return this.effect(concept, await this.write({ concept: c, author: key, entity, refs, body: null }));
        });
    }
    async rowsToChange(key, m, ids) {
        const other = this.writerRefusal(key);
        if (other)
            return other;
        const held = new Map((await this.store.scan({ ids })).map((x) => [x.id, x]));
        const out = [];
        for (const id of ids) {
            const r = held.get(id);
            // A record the key may not read is answered as one not held, so its existence is not told.
            if (!r ||
                r.concept !== conceptKey(m.concept) ||
                !isRow(r) ||
                r.entity === '' ||
                !(await this.o.access.may(key, 'read', r.entity)))
                return refuse('not-held', `no such record is held: ${id}`);
            if (!(await this.o.access.may(key, 'write', r.entity)))
                return refuse('not-allowed', `this key may not write ${r.entity}`);
            out.push(r);
        }
        return out;
    }
    // Commitments.
    /** Writes a commitment and the caller's attestation to it. */
    commit(key, body) {
        return this.alone(async () => {
            const why = this.writerRefusal(key) ?? (await this.attestRefusal(key, body));
            if (why)
                return why;
            const entity = subjectOf(body);
            const record = await this.write({ concept: COMMITMENT, author: key, entity, refs: [], body });
            await this.cosign(key, record);
            return { kind: 'effect', record, value: body, awaits: [] };
        });
    }
    /** Attests to a commitment another signer wrote. */
    attest(key, commitment) {
        return this.alone(async () => {
            const [c] = (await this.store.scan({
                ids: [commitment],
                concepts: [COMMITMENT],
            }));
            if (!c)
                return refuse('not-held', `no such commitment is held: ${commitment}`);
            const why = this.writerRefusal(key) ?? (await this.attestRefusal(key, c.body));
            if (why)
                return why;
            return { kind: 'effect', record: await this.cosign(key, c), value: c.body, awaits: [] };
        });
    }
    cosign(key, c) {
        const refs = [{ role: 'cosigns', target: c.id }];
        return this.write({ concept: ATTEST, author: key, entity: c.entity, refs, body: null });
    }
    /**
     * Why a key may not attest: it is no signer, it lacks a record the commitment names, or it already
     * attested to a conflicting one. The last is a single signer's own promise, read from its own
     * records, so keeping it needs no one else; a key used on two devices has to share them first.
     */
    async attestRefusal(key, body) {
        const bad = commitmentRefusal(this.schema, body);
        if (bad)
            return refuse('bad-request', `the commitment ${bad}`);
        const rules = rulesOf(this.schema, body);
        if (!rules)
            return refuse('no-seal-rule', 'a concept it settles has no seal');
        if (!rules.some((r) => signersOf(r).includes(key)))
            return refuse('not-a-signer', 'this key signs for none of its concepts');
        const cut = body.kind === 'choose' ? [body.winner] : body.cut;
        const held = await this.store.scan({ ids: cut });
        if (held.length < cut.length)
            return refuse('not-held', 'it names records this device lacks');
        if (!held.every((r) => this.belongs(body, r)))
            return refuse('bad-request', 'the commitment names a record it is not about');
        const { attests } = await this.ballot(subjectOf(body));
        return attests.some((a) => a.by === key && conflicts(a.body, body))
            ? refuse('already-attested', 'this key already attested to a commitment that conflicts')
            : null;
    }
    belongs(body, r) {
        if (body.kind === 'close')
            return this.inScope(scopeOfClose(body), r);
        if (this.names.get(r.concept) !== body.concept || !isRow(r))
            return false;
        return body.kind === 'order'
            ? r.entity === body.entity
            : r.body[body.field] === body.value;
    }
    // Records from elsewhere.
    /**
     * Admits records that arrived, each judged on this device by the same rules a local write meets: a
     * content id, a declared concept, a body and refs that fit it, its author's signature and its
     * author's ability to write at its stamp. A record refused because its grant has not arrived is
     * admitted when sent again after it.
     */
    admit(records) {
        return this.alone(async () => {
            if (this.store.signs)
                throw new PenError('a log that signs its records takes others by `pull`, which checks them');
            const good = [];
            const refused = [];
            for (const r of records) {
                const reason = shapeRefusal(r) ?? (await this.admitRefusal(r));
                if (reason === null)
                    good.push(r);
                else
                    refused.push({ id: String(r?.id), reason });
            }
            await this.append(good);
            return { admitted: good.map((r) => r.id), refused };
        });
    }
    async admitRefusal(r) {
        if (r.id !== this.idOf(r))
            return 'its id is not its content';
        if (!(await this.o.authentic(r)))
            return 'its author did not sign it';
        if (r.concept === COMMITMENT) {
            const why = commitmentRefusal(this.schema, r.body);
            if (why)
                return `the commitment ${why}`;
            return r.entity === subjectOf(r.body) && r.refs.length === 0
                ? null
                : 'the commitment is not filed under its subject';
        }
        if (r.concept === ATTEST)
            return r.body === null && r.refs.length === 1 && r.refs[0]?.role === 'cosigns'
                ? null
                : 'an attestation cosigns one commitment and says nothing else';
        const name = this.names.get(r.concept);
        const m = name === undefined ? undefined : modelOf(this.schema, name);
        if (!m)
            return `undeclared concept ${r.concept}`;
        const why = refsRefusal(m, r) ?? (isRow(r) ? bodyRefusal(m, r.body) : null);
        if (why)
            return why;
        return (await this.o.access.may(r.author, 'write', r.entity, r.stamp))
            ? null
            : `its author may not write ${r.entity}, by the grants held here`;
    }
}
/** How many sets of concepts are kept loaded, and how many verdicts of access on each. */
const KEPT = 4;
/** How many reads of a few entities are kept. */
const KEPT_FEW = 32;
/** Whether a closed record has no key here yet, where a redacted one never will. */
const isWaiting = (x) => isClosed(x) &&
    (typeof x.body !== 'object' || x.body === null || !Object.hasOwn(x.body, '@redacted'));
const emptyShelf = () => ({
    ...{ records: [], ids: new Map(), entities: [], known: new Set(), behind: [], closed: 0 },
    ...{ made: [], parts: new Map() },
});
const recordOf = (shelf, id) => {
    const at = shelf.ids.get(id);
    return at === undefined ? undefined : shelf.records[at];
};
function shelve(to, r) {
    const at = to.records.length;
    to.records.push(r);
    to.ids.set(r.id, at);
    if (!isClosed(r) && !to.known.has(r.entity)) {
        to.known.add(r.entity);
        to.entities.push(r.entity);
    }
    if (to.about)
        note(to.about, r, at);
    if (isClosed(r))
        to.closed++;
    if (to.closed > 0)
        to.behind.push(...behindWith(to, r));
}
const laterOf = (x) => [...targets(x, 'supersedes'), ...targets(x, 'retracts')];
/** What there is to ask because of this record, the last one on the shelf: as the later one, as one it names, or as a request. */
function behindWith(shelf, r) {
    const { target } = aboutOf(shelf);
    const pair = (x, id, by) => {
        const entity = recordOf(shelf, id)?.entity;
        // A closed target is shown to nobody.
        return entity ? [{ later: x.id, target: id, author: by.author, stamp: by.stamp, entity }] : [];
    };
    const closedBehind = (x) => [x, ...targets(x, 'answers').flatMap((id) => recordOf(shelf, id) ?? [])].filter(isClosed);
    const naming = (target.get(r.id) ?? []).map((at) => shelf.records[at]);
    return [
        ...laterOf(r).flatMap((id) => closedBehind(r).flatMap((by) => pair(r, id, by))),
        ...naming.flatMap((x) => laterOf(x).includes(r.id) ? closedBehind(x).flatMap((by) => pair(x, r.id, by)) : []),
        ...(isClosed(r)
            ? naming.flatMap((x) => targets(x, 'answers').includes(r.id) ? laterOf(x).flatMap((id) => pair(x, id, r)) : [])
            : []),
    ];
}
function aboutOf(shelf) {
    if (!shelf.about) {
        shelf.about = { entity: new Map(), target: new Map() };
        for (const [at, r] of shelf.records.entries())
            note(shelf.about, r, at);
    }
    return shelf.about;
}
function note(about, r, at) {
    const add = (to, k) => {
        const list = to.get(k);
        if (list)
            list.push(at);
        else
            to.set(k, [at]);
    };
    add(about.entity, r.entity);
    for (const k of new Set(r.refs.map((x) => x.target)))
        add(about.target, k);
}
/** The places before `length`, of `now` and of what was said then. */
const sameUpTo = (length, now, then) => {
    let count = 0;
    for (const at of now)
        if (at < length) {
            if (!then.has(at))
                return false;
            count++;
        }
    return count === then.size;
};
/** Records as they were read, with what has to be asked about them before anyone is shown one. */
class Loaded {
    shelf;
    size;
    about;
    asked;
    /** Whether any is closed, and whether one of those waits for its key. */
    hasClosed;
    waits;
    constructor(records, shelf = emptyShelf(), waited = false) {
        this.shelf = shelf;
        for (const r of records)
            shelve(shelf, r);
        this.size = shelf.records.length;
        this.about = shelf.entities.length;
        this.asked = shelf.behind.length;
        this.hasClosed = shelf.closed > 0;
        this.waits = waited || records.some(isWaiting);
    }
    get(id) {
        const at = this.shelf.ids.get(id);
        return at === undefined || at >= this.size ? undefined : this.shelf.records[at];
    }
    get records() {
        return this.shelf.records.slice(0, this.size);
    }
    /** The entities they are about. */
    get entities() {
        const { entities } = this.shelf;
        return entities.length === this.about ? entities : entities.slice(0, this.about);
    }
    /** For each pair of a later record and one it names: each closed record behind it. */
    get behind() {
        const { behind } = this.shelf;
        return behind.length === this.asked ? behind : behind.slice(0, this.asked);
    }
    /** These and others that came since, for the cost of the others, unless others were already added to these. */
    with(added) {
        // One that came twice since is one record.
        const fresh = [
            ...new Map(added.flatMap((x) => (this.get(x.id) ? [] : [[x.id, x]]))).values(),
        ];
        if (fresh.length === 0)
            return this;
        return this.shelf.records.length === this.size
            ? new Loaded(fresh, this.shelf, this.waits)
            : new Loaded([...this.records, ...fresh]);
    }
    /** What a scan for these entities finds among them, with the closed records behind it. It is kept, and added to in turn. */
    of(entities) {
        const { shelf, size } = this;
        const { entity } = aboutOf(shelf);
        const own = new Set(entities);
        const name = canonicalJson([...own].sort());
        const had = shelf.parts.get(name);
        if (had && had.of > size)
            return this.part(own, entity);
        const loaded = !had
            ? this.part(own, entity)
            : had.of === size
                ? had.loaded
                : had.loaded.with(shelf.records.slice(had.of, size).flatMap((r) => this.broughtBy(r, own)));
        shelf.parts.delete(name);
        shelf.parts.set(name, { loaded, of: size });
        for (const oldest of [...shelf.parts.keys()].slice(0, -KEPT_FEW))
            shelf.parts.delete(oldest);
        return loaded;
    }
    part(own, places) {
        const mine = [...own].flatMap((x) => (places.get(x) ?? []).flatMap((at) => at < this.size ? [this.shelf.records[at]] : []));
        return new Loaded(this.hasClosed
            ? [...new Map(mine.flatMap((r) => this.broughtBy(r, own)).map((x) => [x.id, x])).values()]
            : mine);
    }
    /** What belongs with these entities once `r` is here: itself, and the closed records that name one of theirs or are answered. */
    broughtBy(r, own) {
        const mine = !isClosed(r) && own.has(r.entity);
        if (!this.hasClosed)
            return mine ? [r] : [];
        const isOwn = (id) => {
            const x = this.get(id);
            return x !== undefined && !isClosed(x) && own.has(x.entity);
        };
        const namesOwn = (x) => x.refs.some(({ target }) => isOwn(target));
        const behind = (x) => [x, ...targets(x, 'answers').flatMap((id) => this.get(id) ?? [])].filter(isClosed);
        const naming = (aboutOf(this.shelf).target.get(r.id) ?? []).flatMap((at) => at < this.size ? [this.shelf.records[at]] : []);
        return [
            ...(mine ? [r, ...naming.flatMap(behind)] : []),
            ...(namesOwn(r) ? behind(r) : []),
            ...(isClosed(r) && naming.some((x) => targets(x, 'answers').includes(r.id) && namesOwn(x))
                ? [r]
                : []),
        ];
    }
    /**
     * What a key sees under a verdict of access. What was made before is used again where access says the same of all that it was
     * made of, with what came since.
     */
    under(now, schema) {
        const { made, records, entities, behind } = this.shelf;
        const refused = new Set([...now.refused].map((at) => entities[at]));
        const shown = (r) => isClosed(r) || !refused.has(r.entity);
        const isVoid = new Map([...now.without].map((at) => {
            const { later, target } = behind[at];
            return [pairOf(later, target), { later, target }];
        }));
        const fits = (x) => x.asOf === now.asOf &&
            x.of <= this.size &&
            sameUpTo(x.entities, now.refused, x.refused) &&
            sameUpTo(x.behind, now.without, x.without);
        let had;
        for (const x of made)
            if (fits(x) && (!had || x.of >= had.of))
                had = x;
        const held = had?.of === this.size
            ? had.held
            : (had?.held.with(records.slice(had.of, this.size).filter(shown), isVoid) ??
                new Held(schema, this.records.filter(shown), now.asOf, isVoid));
        if (had)
            made.splice(made.indexOf(had), 1);
        made.push({ ...now, held, of: this.size, entities: this.about, behind: this.asked });
        made.splice(0, made.length - KEPT);
        return held;
    }
}
/** What a response says of the closed records it relies on, when there are any. */
const behind = (held) => held.behind.length > 0 ? { closed: held.behind } : {};
/** Splits `data` into a body and the refs its `connect`s name. */
function split(m, data) {
    const body = {};
    const refs = [];
    for (const [k, v] of Object.entries(data)) {
        if (Object.hasOwn(m.fields, k))
            body[k] = v;
        else
            refs.push({
                role: (m.relations?.[k]).role,
                target: v.connect.id,
            });
    }
    return { body, refs };
}
/** What a new version of `base` says: all that it said, with the changes, in place of the versions named. */
function versionOf(m, author, base, replaces, data) {
    const { body: changed, refs: named } = split(m, data);
    const roles = new Set(named.map((x) => x.role));
    const refs = [
        ...base.refs.filter((x) => x.role !== 'supersedes' && !roles.has(x.role)),
        ...named,
        ...replaces.map((target) => ({ role: 'supersedes', target })),
    ];
    const body = { ...base.body, ...changed };
    // What is held may have been written under another schema.
    const why = bodyRefusal(m, body);
    return why
        ? refuse('bad-request', `the new version of ${base.id}: ${why}`)
        : { concept: base.concept, author, entity: base.entity, refs, body };
}
/** Why an entity without a current version is not new here, or `null`. `rows` are the versions of it that are held. */
function goneRefusal(held, m, entity, rows) {
    const ids = new Set(rows.map((x) => x.id));
    const key = conceptKey(m.concept);
    const isEnded = rows.some((x) => held.later(x, 'retracts').length > 0) ||
        // A deletion may come before what it ends.
        held.records.some((x) => x.concept === key &&
            x.entity === entity &&
            targets(x, 'retracts').some((id) => !ids.has(id)));
    if (isEnded)
        return refuse('deleted', `${entity} was deleted: create it again if it is to be back`);
    return rows.length > 0
        ? refuse('not-allowed', `the current version of ${entity} is closed to this device`)
        : null;
}
function refsRefusal(m, r) {
    const ones = Object.values(m.relations ?? {}).filter((x) => x.kind === 'one');
    const count = (role) => targets(r, role).length;
    if (!isRow(r))
        return m.delete &&
            r.body === null &&
            count('retracts') === 1 &&
            count('answers') === (m.delete === true ? 0 : 1) &&
            r.refs.length === (m.delete === true ? 1 : 2)
            ? null
            : `${r.concept} records are not ended this way`;
    if (m.asks) {
        const asked = targets(r, 'asks');
        if (asked.length === 0)
            return 'the request asks for nothing';
        if (new Set(asked).size < asked.length || (asked.includes(ALL) && asked.length > 1))
            return 'the request lists records twice, or beside everything';
    }
    for (const { role } of r.refs) {
        if (role === 'asks' && m.asks)
            continue;
        if (role === 'supersedes' && isVersioned(m))
            continue;
        if (!ones.some((x) => x.role === role))
            return `role ${role} is not one of ${r.concept}`;
        if (count(role) > 1)
            return `role ${role} names two records`;
    }
    return null;
}
/** Why something that arrived is not a record at all, or `null`. */
function shapeRefusal(x) {
    if (typeof x !== 'object' || x === null)
        return 'is no record';
    const r = x;
    if (![r['id'], r['concept'], r['author'], r['entity']].every((v) => typeof v === 'string' && v !== ''))
        return 'is no record';
    if (!Number.isSafeInteger(r['stamp']) || r['body'] === undefined)
        return 'is no record';
    if (Object.keys(r).length !== 7)
        return 'has other keys than a record';
    const ref = (y) => typeof y === 'object' &&
        y !== null &&
        Object.keys(y).sort().join() === 'role,target' &&
        Object.values(y).every((v) => typeof v === 'string' && v !== '');
    return Array.isArray(r['refs']) && r['refs'].every(ref) ? null : 'its refs are malformed';
}
