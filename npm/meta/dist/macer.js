/**
 * MACER's five levels as types (ADR-37 §1): Metatype, Archetype, Concept, Entity, Relation.
 *
 * A record here is the shape every other module reads: who wrote it, when (its stamp, the record
 * time of ADR-37 §14), which concept version it was written against, which entity it is about, its
 * relations, and its body. The bytes on the wire stay `@cosys/macer`'s (deterministic CBOR, ADR-37
 * §9a); this SDK works on the decoded shape and takes an id function so it never picks a hash.
 *
 * @module
 */
/** The seven metatypes: ADR-37's five, in its order, then ADR-43's two. */
export const METATYPES = [
    'temporal',
    'monetary',
    'medical',
    'cadastral',
    'organisational',
    'electoral',
    'cryptographic',
];
/** The five archetypes, in ADR-37's order. */
export const ARCHETYPES = [
    'ephemeral',
    'numerical',
    'monoidal',
    'categorical',
    'algebraic',
];
/** `name@version`, the key a record names its concept by. */
export const conceptKey = (c) => `${c.name}@${c.version}`;
/** The relation roles the kernel itself uses (ADR-37 §11, §15). */
export const KERNEL_ROLES = [
    'supersedes',
    'retracts',
    'strikes',
    'cosigns',
    'seals',
    'subject',
];
/** Targets of a record's relations with the given role. */
export const targets = (r, role) => r.refs.filter((x) => x.role === role).map((x) => x.target);
/**
 * A registry of concepts: the closed world a door admits (ADR-41 §2, "every action is a record of a
 * declared concept"). A record of an undeclared concept, or with a role its concept does not list,
 * is refused with a reason.
 */
export class Registry {
    byKey;
    constructor(concepts) {
        const m = new Map();
        for (const c of concepts) {
            const k = conceptKey(c);
            if (m.has(k))
                throw new Error(`concept declared twice: ${k}`);
            // As the Lean attribute does: the vocabularies are closed, and a new one needs its own ADR.
            if (!METATYPES.includes(c.metatype)) {
                throw new Error(`concept ${k}: metatype ${String(c.metatype)} is not one of ${METATYPES.join(', ')}`);
            }
            if (!ARCHETYPES.includes(c.archetype)) {
                throw new Error(`concept ${k}: archetype ${String(c.archetype)} is not one of ${ARCHETYPES.join(', ')}`);
            }
            m.set(k, c);
        }
        this.byKey = m;
    }
    get(key) {
        return this.byKey.get(key);
    }
    concepts() {
        return [...this.byKey.values()];
    }
    /** `admits`: why a record is refused, or `null` when it is admitted. */
    refusal(r) {
        const c = this.byKey.get(r.concept);
        if (!c)
            return `undeclared concept ${r.concept}`;
        if (c.roles) {
            const allowed = new Set([...c.roles, ...KERNEL_ROLES]);
            const bad = r.refs.find((x) => !allowed.has(x.role));
            if (bad)
                return `role ${bad.role} not declared by ${r.concept}`;
        }
        return null;
    }
    admits(r) {
        return this.refusal(r) === null;
    }
}
