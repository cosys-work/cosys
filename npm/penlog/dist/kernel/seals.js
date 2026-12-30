/**
 * Which records count, by a signed list. A seal is a record that names the records that count and
 * those that do not. A later seal extends earlier ones and lists only what is new, so what a seal says is its own
 * list with all that it extends, and seals are ordered by containment.
 *
 * A seal counts once enough of its signers agreed to it, by a rule known ahead of it. More than half of them have
 * to, and a signer agrees only to what contains all they agreed to before. Then any two seals that count are both
 * inside one that a signer of both agreed to, so they never say opposite things of a record. When they do, a signer broke that
 * promise, and `signedApart` names them.
 *
 * What a seal says of a record is never taken back, by it or by one that extends it. What it does not name is not
 * settled yet, and no answer here comes from something not being held.
 *
 * These rules are provisional, and each has a test. A library or an app adds its own as a `SealRule`.
 *
 * All of it is in the refs, which a sealed record leaves readable. They name ids, and never a person.
 *
 * | role | on | points at |
 * | --- | --- | --- |
 * | `of` | a seal, a stamp | what is sealed: a group's id, or any name agreed ahead |
 * | `extends` | a seal | an earlier seal of the same |
 * | `counts` | a seal | a record that counts |
 * | `refuses` | a seal | a record that does not count |
 * | `agrees` | a stamp | a seal that its author agrees to, and so to all that it extends |
 * | `saw` | a stamp | a record that its author had seen by the stamp's time |
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { bit, has, within } from './bits.js';
import { NOT_YET } from './log.js';
/** The concept of a seal: a record that lists which records count and which do not. */
export const SEAL = 'seal@1';
/** The concept of a stamp, by which a key agrees to seals and says what it had seen. */
export const STAMP = 'stamp@1';
/** The role that points from a seal or a stamp to what is sealed: a group's id, or any name agreed ahead. */
export const OF = 'of';
/** The role that points from a seal to an earlier one of the same, whose lists it takes over. */
export const EXTENDS = 'extends';
/** The role that points from a seal to a record that counts. */
export const COUNTS = 'counts';
/** The role that points from a seal to a record that does not count. */
export const REFUSES = 'refuses';
/** The role that points from a stamp to a seal its author agrees to, and so to all that the seal extends. */
export const AGREES = 'agrees';
/** The role that points from a stamp to a record its author had seen by the stamp's time. */
export const SAW = 'saw';
/** So many of these keys, each once, and never more than there are. */
class Enough {
    need;
    among;
    constructor(among, need) {
        this.need = need;
        this.among = new Set(among);
        if (!Number.isSafeInteger(need) || need < 1 || need > this.among.size)
            throw new PenError(`${need} of ${this.among.size} keys can never agree`);
    }
}
/** Whose agreement makes a seal count: `need` of the keys in `among`, and more than half of them. */
export class Quorum extends Enough {
    who = 'signers';
    /** Throws when half of the keys could agree without the other half, since two seals could then count that share no signer. */
    static of(among, need) {
        const quorum = new Quorum(among, need);
        if (need * 2 <= quorum.among.size)
            throw new PenError(`${need} of ${quorum.among.size} signers is not more than half`);
        return quorum;
    }
}
/** Who has to have seen a record before leaving it out is held against a seal: `need` of the keys in `among`. */
export class Witnesses extends Enough {
    who = 'witnesses';
    static of(among, need) {
        return new Witnesses(among, need);
    }
}
/** Seals waited for at once. Anyone may name one that never comes. */
const MOST_WAITING = 1000;
const targets = (refs, role) => [
    ...new Set(refs.filter((x) => x.role === role).map((x) => x.target)),
];
const at = (map, key, none) => {
    const found = map.get(key) ?? none;
    map.set(key, found);
    return found;
};
/**
 * The seals that are known here, and what they settle. Read those held with `learn` when the log is opened,
 * and ask `mayWrite` in its door, beside the question who may write.
 */
export class Seals {
    rule;
    added;
    seals = [];
    byId = new Map();
    /** Which seals name a record, on each side. */
    counting = new Map();
    refusing = new Map();
    /** By what is sealed and the seal, who agreed. */
    agreed = new Map();
    /** By what is sealed and the record that was seen, the stamps by their ids. */
    seen = new Map();
    /** Seals that can never count, and why. An id is the hash of its content, so none is judged twice. */
    refused = new Map();
    /** Seals that wait for one they extend, by what they wait for. */
    waiting = new Map();
    /** The seals of each name that count, until something new is learned. */
    standing = new Map();
    /**
     * Anyone can write a seal, so `rule` says whose agreement makes one count, for what is sealed. Once it is given it must stay: to change who signs, begin another name. `null` while nobody was agreed on.
     *
     * `added` are the rules of the app and of its libraries, asked in this order.
     */
    constructor(rule, added = []) {
        this.rule = rule;
        this.added = added;
    }
    /** Takes in seals and stamps in any order. A seal that waits for another counts once that one is here. */
    learn(records) {
        for (const r of records)
            this.mayWrite(r);
    }
    /**
     * What a door says of a seal or a stamp, which it also learns. It lets any other record in. `NOT_YET` while a
     * seal it extends is not here. That it is let in does not say that it counts.
     */
    mayWrite(r) {
        if (r.concept === SEAL)
            return this.judge(r);
        if (r.concept !== STAMP)
            return null;
        const [of, ...more] = targets(r.refs, OF);
        const [saw, agrees] = [targets(r.refs, SAW), targets(r.refs, AGREES)];
        if (of === undefined || more.length > 0)
            return 'a stamp says of one thing';
        if (saw.length + agrees.length === 0)
            return 'a stamp names what its author saw or agrees to';
        for (const id of saw)
            at(at(this.seen, of, new Map()), id, new Map()).set(r.id, { by: r.author, at: r.stamp });
        for (const id of agrees)
            at(at(this.agreed, of, new Map()), id, new Set()).add(r.author);
        this.standing.delete(of);
        return null;
    }
    /**
     * What the seals that count say of a record, or `null` while none of them names it. As more arrives, `null` can become an
     * answer, and an answer can only become `contested`.
     */
    now(of, record) {
        return this.said(this.countingOf(of), record);
    }
    /** What one seal says of a record, with all it extends. It never changes. `null` too when the seal is not known here. */
    asOf(seal, record) {
        return this.said(this.byId.get(seal)?.past ?? 0n, record);
    }
    /** What these seals say together, or without them every seal that counts now. `null` when one is not known here. */
    sealed(of, seals) {
        const found = seals?.map((id) => this.byId.get(id));
        if (found?.some((s) => s?.of !== of))
            return null;
        return this.listOf(of, found ? found.reduce((all, s) => all | s.past, 0n) : this.countingOf(of));
    }
    listOf(of, past) {
        const all = this.seals.filter((s) => has(past, s.at));
        const inner = new Set(all.flatMap((s) => s.extends));
        return {
            of,
            counts: new Set(all.flatMap((s) => s.counts)),
            refuses: new Set(all.flatMap((s) => s.refuses)),
            heads: all
                .map((s) => s.id)
                .filter((id) => !inner.has(id))
                .sort(),
        };
    }
    /** Whether a seal counts. Once it does, it always does. */
    isCounting(seal) {
        const s = this.byId.get(seal);
        return s !== undefined && has(this.countingOf(s.of), s.at);
    }
    /**
     * Why this key may not agree to a seal, or `null`. Ask it before stamping a seal: it names an earlier one that the key
     * agreed to and that this one does not extend. Seal the two together instead.
     */
    mayAgree(key, seal) {
        const s = this.byId.get(seal);
        if (!s)
            return 'that seal is not known here';
        const other = this.signedBy(s.of, key).find((x) => !within(x.past, s.past) && !within(s.past, x.past));
        return other ? `it agreed to ${other.id}, which this one does not extend` : null;
    }
    /** The signers who agreed to two seals that stand apart, with one such pair each. No later record takes it back. */
    signedApart(of) {
        return [...(this.rule(of)?.among ?? [])].sort().flatMap((by) => {
            const own = this.signedBy(of, by);
            for (const a of own)
                for (const b of own)
                    if (a.id < b.id && !within(a.past, b.past) && !within(b.past, a.past))
                        return [{ by, seals: [a.id, b.id] }];
            return [];
        });
    }
    /**
     * The records that a seal leaves out without saying so, though `witnesses.need` of the witnesses had stamped
     * them before the time the seal itself gives. It needs only records that are there, so no later one takes it back. To leave a record out openly, a seal `refuses` it.
     *
     * Neither the seal's author nor its signers are witnesses here. A seal that gives an early time leaves
     * out less by this measure, and what came after that time is then plainly not settled.
     */
    leftOut(seal, witnesses) {
        const s = this.byId.get(seal);
        const rule = s && this.rule(s.of);
        if (!s || !rule)
            return [];
        const who = new Set([...witnesses.among].filter((k) => k !== s.author && !rule.among.has(k)));
        return [...(this.seen.get(s.of) ?? [])]
            .filter(([record]) => this.said(s.past, record) === null)
            .map(([record, stamps]) => ({
            record,
            shown: [...stamps].filter(([, x]) => who.has(x.by) && x.at < s.stamp),
        }))
            .filter(({ shown }) => new Set(shown.map(([, x]) => x.by)).size >= witnesses.need)
            .map(({ record, shown }) => ({ record, stamps: shown.map(([id]) => id).sort() }))
            .sort((a, b) => (a.record < b.record ? -1 : 1));
    }
    said(past, record) {
        const counts = ((this.counting.get(record) ?? 0n) & past) !== 0n;
        const refuses = ((this.refusing.get(record) ?? 0n) & past) !== 0n;
        return counts && refuses ? 'contested' : counts ? 'counts' : refuses ? 'refused' : null;
    }
    /** The seals a key wrote or stamped. */
    signedBy(of, key) {
        const agreed = this.agreed.get(of);
        return this.seals.filter((s) => s.of === of && (s.author === key || agreed?.get(s.id)?.has(key)));
    }
    /** Whoever agrees to a seal agrees to all that it extends, so what counts is closed under `extends`. */
    countingOf(of) {
        const kept = this.standing.get(of);
        if (kept !== undefined)
            return kept;
        const rule = this.rule(of);
        // Not kept, since a rule may still come.
        if (!rule)
            return 0n;
        const agreed = [...rule.among].map((key) => this.signedBy(of, key).reduce((x, s) => x | s.past, 0n));
        let all = 0n;
        for (const s of this.seals)
            if (s.of === of && agreed.filter((x) => has(x, s.at)).length >= rule.need)
                all |= bit(s.at);
        this.standing.set(of, all);
        return all;
    }
    judge(r) {
        if (this.byId.has(r.id))
            return null;
        const again = this.refused.get(r.id);
        if (again !== undefined)
            return again;
        const said = this.weigh(r);
        if (said === NOT_YET) {
            const missing = targets(r.refs, EXTENDS).find((id) => !this.byId.has(id));
            const others = this.waiting.get(missing) ?? [];
            // One that finds no room is asked about again when its tile is next pulled.
            if (this.waiting.size < MOST_WAITING && !others.some((x) => x.id === r.id))
                this.waiting.set(missing, [...others, r]);
            return said;
        }
        if (said !== null)
            this.refused.set(r.id, said);
        const next = this.waiting.get(r.id) ?? [];
        this.waiting.delete(r.id);
        for (const x of next)
            this.judge(x);
        return said;
    }
    /** Judges a seal on what it extends alone, so that every device says the same of it. */
    weigh(r) {
        const [of, ...more] = targets(r.refs, OF);
        if (of === undefined || more.length > 0)
            return 'a seal says of one thing';
        const before = targets(r.refs, EXTENDS);
        const never = before.find((id) => this.refused.has(id));
        if (never !== undefined)
            return `it extends ${never}, which does not count`;
        const found = before.map((id) => this.byId.get(id));
        if (found.some((s) => s && s.of !== of))
            return 'it extends a seal of something else';
        if (found.some((s) => !s))
            return NOT_YET;
        const known = found.reduce((all, s) => all | s.past, 0n);
        const counts = targets(r.refs, COUNTS);
        const refuses = targets(r.refs, REFUSES);
        const first = found[0]?.past ?? 0n;
        const joined = this.seals.filter((s) => has(known, s.at) && !has(first, s.at));
        const both = counts.find((id) => refuses.includes(id) || this.said(known, id) === 'refused') ??
            refuses.find((id) => this.said(known, id) === 'counts') ??
            joined
                .flatMap((s) => [...s.counts, ...s.refuses])
                .sort()
                .find((id) => this.said(known, id) === 'contested');
        if (both !== undefined)
            return `it both counts and refuses ${both}`;
        if (this.added.length > 0) {
            const seal = { ...r, of, counts, refuses, before: this.listOf(of, known) };
            for (const { name, judge } of this.added) {
                const why = judge(seal);
                if (why !== null)
                    return `${name}: ${why}`;
            }
        }
        const place = this.seals.length;
        const { id, author, stamp } = r;
        const past = known | bit(place);
        const seal = { id, at: place, of, author, stamp, past, extends: before, counts, refuses };
        this.seals.push(seal);
        this.byId.set(id, seal);
        for (const [named, on] of [
            [counts, this.counting],
            [refuses, this.refusing],
        ])
            for (const x of named)
                on.set(x, (on.get(x) ?? 0n) | bit(place));
        this.standing.delete(of);
        return null;
    }
}
/** The refs of a seal of `of`, on top of what `from` says. List only what is new. */
export const sealOf = (of, from, { counts = [], refuses = [] }) => [
    { role: OF, target: of },
    ...refsTo(EXTENDS, from?.heads ?? []),
    ...refsTo(COUNTS, counts),
    ...refsTo(REFUSES, refuses),
];
/** The refs of a stamp: its author has seen these records, and agrees to these seals. */
export const stampOf = (of, { saw = [], agrees = [] }) => [{ role: OF, target: of }, ...refsTo(AGREES, agrees), ...refsTo(SAW, saw)];
const refsTo = (role, to) => [...new Set(to)].sort().map((target) => ({ role, target }));
