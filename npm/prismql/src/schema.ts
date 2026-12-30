/**
 * A PrismQL schema: MACER concepts with their fields and relations. The schema decides which
 * operations exist: a concept that allows no later record has no
 * `update`, one that declares no unique field has no `findUnique` by it.
 *
 * @module
 */

import {
  conceptKey,
  ruleRefusal,
  parseArchetype,
  parseMetatype,
  type Concept,
  type SealRule,
} from '@cosys/meta';

/** One field of a concept's body. */
export type Field =
  | {
      readonly type: 'string';
      readonly oneOf?: readonly string[];
      readonly optional?: boolean;
    }
  | {
      readonly type: 'number';
      /** Least value allowed. At zero or above, a running sum only grows. */
      readonly min?: number;
      /** Greatest value allowed. At zero or below, a running sum only falls. */
      readonly max?: number;
      readonly optional?: boolean;
    }
  | { readonly type: 'boolean'; readonly optional?: boolean };

/**
 * A relation along a ref role. `one`: this concept's record names the other. `many`: the other
 * concept's records name this one.
 */
export interface Relation {
  readonly kind: 'one' | 'many';
  /** The other concept's name in this schema. */
  readonly concept: string;
  readonly role: string;
}

/** A concept as PrismQL reads it. */
export interface Model {
  readonly concept: Concept;
  readonly fields: Readonly<Record<string, Field>>;
  readonly relations?: Readonly<Record<string, Relation>>;
  /** Gone. A concept can be updated when its archetype is `versioned`, as in `versioned('categorical')` of `@cosys/meta`. */
  readonly update?: never;
  /**
   * Whether a later record may end one (`delete`), and what that takes. A name is that of the concept in this schema by
   * which it is requested, such as `deletionRequest`. Over PenLog it is always a name. `true` asks for no request.
   */
  readonly delete?: boolean | string;
  /** Whether a record of this concept asks for others to be ended, as `deletionRequest` does. It says which in `asks`. */
  readonly asks?: boolean;
  /** Fields whose value one record at most may hold: which one is chosen by a commitment. */
  readonly unique?: readonly string[];
  /**
   * A bound on the running sum of a field per entity (a stock that stays at or above `min`). An
   * entry counts only at its place in a committed order.
   */
  readonly bound?: { readonly field: string; readonly min: number };
  /** Who signs a commitment on this concept. Without one, only monotone and as-held reads run. */
  readonly seal?: SealRule;
}

/** What a model has when its records have versions. */
export interface VersionedModel {
  readonly concept: { readonly archetype: { readonly _tag: 'versioned' } };
}

/** The concepts of a program, each under the name its operations go by. `defineSchema` makes one. */
export type Schema = Readonly<Record<string, Model>>;

/** The columns every row has. A field or relation may not take one of these names. */
export const ROW_COLUMNS = [
  'id',
  'entity',
  'author',
  'stamp',
  'replacedBy',
  'endedBy',
  'AND',
  'OR',
  'NOT',
] as const;

/** Relation roles the engine writes itself. */
const ENGINE_ROLES = [
  'supersedes',
  'retracts',
  'answers',
  'asks',
  'cosigns',
  'strikes',
  'seals',
  'subject',
];

/** Concepts the engine writes itself, so no schema may declare them. */
export const COMMITMENT = 'commitment@1';
/** The concept of a signature under a commitment. The engine writes it, so no schema may declare it. */
export const ATTEST = 'attest@1';

/** Why a record may be ended: somebody's administrative duty, or a law. */
const BASES = ['administrative', 'legal'];

/**
 * A request to delete, as a concept to put in a schema: `deletionRequest: { ...deletionRequest, seal }`. It is about the same
 * entity as the records it asks for, lists them in `asks` or says `'everything'` there, and says on what basis and why. Decide in `access`, and in the log's door, who may write one.
 */
export const deletionRequest: {
  readonly concept: {
    readonly name: 'deletion-request';
    readonly version: 1;
    readonly metatype: 'organisational';
    readonly archetype: 'categorical';
  };
  readonly fields: {
    readonly basis: {
      readonly type: 'string';
      readonly oneOf: readonly ['administrative', 'legal'];
    };
    readonly reason: { readonly type: 'string' };
    /** The number of the order or the case, where there is one. */
    readonly reference: { readonly type: 'string'; readonly optional: true };
  };
  readonly asks: true;
} = {
  concept: {
    name: 'deletion-request',
    version: 1,
    metatype: 'organisational',
    archetype: 'categorical',
  },
  fields: {
    basis: { type: 'string', oneOf: ['administrative', 'legal'] },
    reason: { type: 'string' },
    reference: { type: 'string', optional: true },
  },
  asks: true,
};

/** Thrown when a schema cannot be served as declared. */
export class SchemaError extends Error {
  override readonly name = 'SchemaError';
}

/**
 * Checks a schema and gives it back with its literal types. A commitment must have one outcome, so
 * a seal rule needs more than half of its signers: any two majorities share a signer, and a signer
 * signs one side of a conflict (`Engine.attest`).
 */
export function defineSchema<const S extends Schema>(schema: S): S {
  const keys = new Set<string>([COMMITMENT, ATTEST]);
  for (const [name, m] of Object.entries(schema) as [string, Model][]) {
    const bad = (why: string): never => {
      throw new SchemaError(`${name}: ${why}`);
    };
    if (!/^[a-z][A-Za-z0-9]*$/.test(name)) bad('a concept is named in camelCase');
    try {
      parseMetatype(m.concept.metatype);
      parseArchetype(m.concept.archetype);
    } catch (e) {
      bad((e as Error).message);
    }
    if (Object.hasOwn(m, 'update'))
      bad('update is no longer said here: give the concept a versioned archetype');
    const key = conceptKey(m.concept);
    if (keys.has(key)) bad(`${key} is declared twice or is the engine's own`);
    keys.add(key);
    const relations = Object.entries(m.relations ?? {});
    for (const n of [...Object.keys(m.fields), ...relations.map(([r]) => r)]) {
      if ((ROW_COLUMNS as readonly string[]).includes(n) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(n))
        bad(`${n} cannot name a field or a relation`);
    }
    for (const [n, r] of relations) {
      if (Object.hasOwn(m.fields, n)) bad(`${n} is both a field and a relation`);
      if (!Object.hasOwn(schema, r.concept)) bad(`${n} names ${r.concept}, not in this schema`);
      if (ENGINE_ROLES.includes(r.role)) bad(`${n} uses the role ${r.role}, the engine's own`);
      const roles = (r.kind === 'one' ? m : schema[r.concept])?.concept.roles;
      if (roles && !roles.includes(r.role))
        bad(`${n}: the concept does not declare role ${r.role}`);
    }
    for (const u of m.unique ?? []) if (!Object.hasOwn(m.fields, u)) bad(`unique ${u} is no field`);
    if (m.bound) {
      const f = Object.hasOwn(m.fields, m.bound.field) ? m.fields[m.bound.field] : undefined;
      if (f?.type !== 'number' || f.optional) bad('a bound is on a required number field');
      if (m.bound.min > 0) bad('a bound starts from an empty sum, so min is zero or below');
      if (isVersioned(m) || m.delete)
        bad('a bounded concept corrects by a new entry, so it is not versioned and has no delete');
    }
    if (m.asks) {
      const basis = Object.hasOwn(m.fields, 'basis') ? m.fields['basis'] : undefined;
      if (
        basis?.type !== 'string' ||
        basis.optional ||
        !basis.oneOf?.every((b) => BASES.includes(b))
      )
        bad(`a request needs a field basis that is one of ${BASES.join(' and ')}`);
      if (Object.hasOwn(m.fields, 'asks') || Object.hasOwn(m.relations ?? {}, 'asks'))
        bad('asks is what the request asks for, so nothing else takes that name');
      // What was ended would come back.
      if (isVersioned(m) || m.delete) bad('a request is not changed or ended');
    }
    if (typeof m.delete === 'string') {
      const asked = Object.hasOwn(schema, m.delete) ? schema[m.delete] : undefined;
      if (!asked) return bad(`delete names ${m.delete}, not in this schema`);
      if (!asked.asks) bad(`${m.delete} does not say asks: true, so it asks for nothing`);
      if (m.seal && !asked.seal)
        bad(`${m.delete} is read with it, so it needs a seal rule as well`);
    }
    if ((m.unique?.length || m.bound) && !m.seal)
      bad('a unique field or a bound is settled by a commitment, so it needs a seal rule');
    if (m.seal) {
      const why = ruleRefusal(m.seal);
      if (why) bad(why);
      if (m.seal.kind === 'lease') bad('a commitment is sealed by a quorum or by witnesses');
      else {
        const signers = m.seal.kind === 'quorum' ? m.seal.parties : m.seal.witnesses;
        if (m.seal.need * 2 <= signers.length)
          bad('a seal needs more than half of its signers, or two commitments could both count');
      }
    }
  }
  return schema;
}

/** The model of a name, or `undefined`; never a property inherited from `Object`. */
export const modelOf = (schema: Schema, name: string): Model | undefined =>
  Object.hasOwn(schema, name) ? schema[name] : undefined;

/** Whether the records of a concept have versions, so that a later one may take the place of an earlier. */
export const isVersioned = (m: Model): boolean => {
  const { archetype } = m.concept;
  return typeof archetype === 'object' && archetype._tag === 'versioned';
};

/**
 * Whether a concept has `upsert`. A unique value is held by whichever record a commitment chooses, so there nothing can be made
 * or updated at once.
 */
export const canUpsert = (m: Model): boolean => isVersioned(m) && !m.unique?.length;

/** Whether a concept lets a later record replace or end one. */
export const hasLater = (m: Model): boolean => isVersioned(m) || Boolean(m.delete);

/** Why a value does not fit a field, or `null`. */
export function valueRefusal(f: Field, v: unknown): string | null {
  switch (f.type) {
    case 'string':
      if (typeof v !== 'string') return 'is not a string';
      return f.oneOf && !f.oneOf.includes(v) ? `is not one of ${f.oneOf.join(', ')}` : null;
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'is not a finite number';
      if (f.min !== undefined && v < f.min) return `is below ${f.min}`;
      return f.max !== undefined && v > f.max ? `is above ${f.max}` : null;
    case 'boolean':
      return typeof v === 'boolean' ? null : 'is not a boolean';
  }
}

/** Why a body is not one of this model's, or `null`. Unknown fields are refused. */
export function bodyRefusal(m: Model, body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'body is no object';
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!Object.hasOwn(m.fields, k)) return `unknown field ${k}`;
  for (const [k, f] of Object.entries(m.fields)) {
    if (!Object.hasOwn(b, k)) {
      if (!f.optional) return `${k} is missing`;
      continue;
    }
    const why = valueRefusal(f, b[k]);
    if (why) return `${k} ${why}`;
  }
  return null;
}
