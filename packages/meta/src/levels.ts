/**
 * MACER's levels as values to build and compose: metatypes, archetypes, concepts and relations.
 *
 * A level is a tagged union, matched with `match`, which does not compile while a case is missing. Every
 * value is plain data: two with the same content are the same, and they can be copied, hashed and sent.
 *
 * There are two spaces, and they are independent:
 *
 * - **The kernel's** metatypes and archetypes are sealed. They alone say how records merge, when a step
 *   needs a seal and whether a concept has versions, so every device agrees on that.
 * - **A user's** are open. Anyone declares one, with rules on what a record holds. A device that does not
 *   know one still stores, merges and sends the records, since nothing there depends on it.
 *
 * @module
 */

import type { Concept, Rec } from './macer.ts';

/** A case of a tagged union, by its name. */
export interface Tag<Name extends string = string> {
  readonly _tag: Name;
}

/** One handler for each case of the union `U`. */
export type Cases<U extends Tag, B> = {
  readonly [Name in U['_tag']]: (value: Extract<U, Tag<Name>>) => B;
};

/** Runs the handler of the case a value is. Leaving out a case is a type error. */
export const match = <U extends Tag, B>(value: U, cases: Cases<U, B>): B =>
  cases[value._tag as U['_tag']](value as never);

// The kernel's space: sealed.

/** The names of the kernel's plain metatypes. */
export type MetatypeName =
  | 'temporal'
  | 'monetary'
  | 'medical'
  | 'cadastral'
  | 'organisational'
  | 'electoral'
  | 'cryptographic';

/** The names of the kernel's plain archetypes. */
export type ArchetypeName =
  | 'ephemeral'
  | 'numerical'
  | 'monoidal'
  | 'categorical'
  | 'algebraic'
  | 'least'
  | 'any'
  | 'every'
  | 'ranked';

/** The kernel's plain metatypes, in the order of their wire indices. */
export const METATYPES: readonly MetatypeName[] = [
  'temporal',
  'monetary',
  'medical',
  'cadastral',
  'organisational',
  'electoral',
  'cryptographic',
];

/** The kernel's plain archetypes, from the oldest on. */
export const ARCHETYPES: readonly ArchetypeName[] = [
  'ephemeral',
  'numerical',
  'monoidal',
  'categorical',
  'algebraic',
  'least',
  'any',
  'every',
  'ranked',
];

type Plain<Name extends string> = Name extends string ? Tag<Name> : never;

/** Several domains at once: a value keeps the invariants of each. `allOf` makes one. */
export interface AllOf extends Tag<'allOf'> {
  readonly parts: readonly Plain<MetatypeName>[];
}

/** The domain a value belongs to, with that domain's invariants (ADR-37 §4, ADR-43). */
export type Metatype = Plain<MetatypeName> | AllOf;

/** A record of named parts, each merged its own way. `product` makes one. */
export interface Product<
  P extends Readonly<Record<string, Shape>> = Readonly<Record<string, Shape>>,
> extends Tag<'product'> {
  readonly parts: P;
}

/** The shape of a value, which fixes how it merges. */
export type Shape = Plain<ArchetypeName> | Product;

/**
 * A shape whose records have versions: a new one names the one before it, and none is erased. It wraps a
 * shape, so a version of a version cannot be written.
 */
export interface Versioned<S extends Shape = Shape> extends Tag<'versioned'> {
  readonly of: S;
}

/** How records of a concept merge, when a step needs a seal, and whether they have versions (ADR-37 §3). */
export type Archetype = Shape | Versioned;

const plain = <Name extends string>(_tag: Name): Tag<Name> => ({ _tag });

/** Valid until a time: a presence, a lease, a grant. */
export const ephemeral: Tag<'ephemeral'> = plain('ephemeral');
/** A measured quantity, each its own record. */
export const numerical: Tag<'numerical'> = plain('numerical');
/** Combines with an identity: a tally, a debit. */
export const monoidal: Tag<'monoidal'> = plain('monoidal');
/** Objects and arrows that compose: the states of a request, a reporting line. */
export const categorical: Tag<'categorical'> = plain('categorical');
/** A composite with an operation of its own: a set, an interval, a polygon. */
export const algebraic: Tag<'algebraic'> = plain('algebraic');
/** The least of numbers: the earliest day, the lowest offer. */
export const least: Tag<'least'> = plain('least');
/** True once one record says so: a fault that anyone reported. */
export const any: Tag<'any'> = plain('any');
/** True while every record says so: a room that all have left. */
export const every: Tag<'every'> = plain('every');
/** An object with a number in `rank`: the one of the highest rank. */
export const ranked: Tag<'ranked'> = plain('ranked');

/** A plain name as the case it stands for, and any other value as it is. */
export type Parsed<A> = A extends string ? Tag<A> : A;

/** A concept with versions, of any shape. */
export const versioned = <const S extends Shape | ArchetypeName>(
  of: S,
): Versioned<Extract<Parsed<S>, Shape>> => {
  const shape = parseArchetype(of);
  if (shape._tag === 'versioned') throw new Error('a version has no versions of its own');
  return { _tag: 'versioned', of: shape as Extract<Parsed<S>, Shape> };
};

/** Parts by name, each merged by its own archetype. */
export const product = <const P extends Readonly<Record<string, Shape | ArchetypeName>>>(
  parts: P,
): Product<{ readonly [K in keyof P]: Extract<Parsed<P[K]>, Shape> }> =>
  parseArchetype({ _tag: 'product', parts }) as never;

/** Domains together. The order they are given in, and one given twice, change nothing. */
export const allOf = (
  first: Metatype | MetatypeName,
  ...more: readonly (Metatype | MetatypeName)[]
): Metatype => {
  const names = new Set(
    [first, ...more].flatMap((x) => {
      const m = parseMetatype(x);
      return m._tag === 'allOf' ? m.parts.map((p) => p._tag) : [m._tag];
    }),
  );
  const parts = METATYPES.filter((name) => names.has(name)).map(
    (name) => ({ _tag: name }) as const,
  );
  const [only] = parts;
  return parts.length === 1 && only ? only : { _tag: 'allOf', parts };
};

/** Whether records of this archetype have versions, so that a later one may take the place of an earlier. */
export const hasVersions = (a: Archetype | ArchetypeName): boolean =>
  parseArchetype(a)._tag === 'versioned';

/** How deep products nest. */
const DEEPEST = 8;
const PART = /^[A-Za-z][A-Za-z0-9_]*$/;

const isObject = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (x: Readonly<Record<string, unknown>>, ...keys: readonly string[]): boolean =>
  Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
/** How a value that is no level is called in an error. */
const said = (x: unknown): string => (isObject(x) ? String(x['_tag']) : String(x));

/** Reads an archetype, from a plain name or from data that came from elsewhere, or throws with the reason. */
export function parseArchetype(x: unknown): Archetype {
  if (isObject(x) && x['_tag'] === 'versioned') {
    if (!only(x, '_tag', 'of')) throw new Error('archetype versioned has one shape, in of');
    return { _tag: 'versioned', of: parseShape(x['of'], 0) };
  }
  return parseShape(x, 0);
}

function parseShape(x: unknown, depth: number): Shape {
  if (isObject(x) && x['_tag'] === 'product') {
    const { parts } = x;
    if (!only(x, '_tag', 'parts') || !isObject(parts) || Object.keys(parts).length === 0)
      throw new Error('archetype product has parts by name');
    if (depth === DEEPEST) throw new Error(`archetype product is nested deeper than ${DEEPEST}`);
    const read = Object.entries(parts).map(([name, part]) => {
      if (!PART.test(name)) throw new Error(`${name} cannot name a part`);
      return [name, parseShape(part, depth + 1)] as const;
    });
    return { _tag: 'product', parts: Object.fromEntries(read) };
  }
  const name = isObject(x) && only(x, '_tag') ? x['_tag'] : x;
  const found = ARCHETYPES.find((a) => a === name);
  if (!found) throw new Error(`archetype ${said(x)} is not one of ${ARCHETYPES.join(', ')}`);
  return { _tag: found };
}

/** Reads a metatype, from a plain name or from data that came from elsewhere, or throws with the reason. */
export function parseMetatype(x: unknown): Metatype {
  if (isObject(x) && x['_tag'] === 'allOf') {
    const { parts } = x;
    if (!only(x, '_tag', 'parts') || !Array.isArray(parts) || parts.length < 2)
      throw new Error('metatype allOf has two parts or more');
    const [first, ...more] = parts.map(parseMetatype) as [Metatype, ...Metatype[]];
    return allOf(first, ...more);
  }
  const name = isObject(x) && only(x, '_tag') ? x['_tag'] : x;
  const found = METATYPES.find((m) => m === name);
  if (!found) throw new Error(`metatype ${said(x)} is not one of ${METATYPES.join(', ')}`);
  return { _tag: found };
}

// A user's space: open.

/** What a user's metatype or archetype asks of a record. It narrows what a record may hold, and nothing else. */
export type Rule =
  | (Tag<'has'> & { readonly field: string })
  | (Tag<'among'> & {
      readonly field: string;
      readonly values: readonly string[];
    })
  | (Tag<'within'> & {
      readonly field: string;
      readonly min?: number;
      readonly max?: number;
    });

/** The field is there in every record. */
export const has = (field: string): Rule => ({ _tag: 'has', field });
/** The field, where a record has it, holds one of these texts. */
export const among = (field: string, values: readonly string[]): Rule => ({
  _tag: 'among',
  field,
  values: [...new Set(values)].sort(),
});
/** The field, where a record has it, holds a number from `min` to `max`. */
export const within = (
  field: string,
  range: { readonly min?: number; readonly max?: number },
): Rule => ({ _tag: 'within', field, ...range });

/** A metatype or an archetype that a user declares, beside the kernel's. */
export interface Kind<
  Space extends 'metatype' | 'archetype' = 'metatype' | 'archetype',
> extends Tag<Space> {
  readonly name: string;
  readonly version: number;
  readonly rules: readonly Rule[];
}

/** What a user's metatype or archetype is made of. `from` gives others whose rules it keeps too. */
export interface KindOptions {
  readonly name: string;
  readonly version: number;
  readonly rules?: readonly Rule[];
  readonly from?: readonly Kind[];
}

const NAME = /^[a-z][a-z0-9-]*$/;

function named(what: string, name: string, version: number): void {
  if (!NAME.test(name))
    throw new Error(`${name} cannot name ${what}: it is lower case, with dashes`);
  if (!Number.isSafeInteger(version) || version < 1)
    throw new Error(`${name}: a version is a whole number from 1`);
}

function kind<Space extends 'metatype' | 'archetype'>(_tag: Space, o: KindOptions): Kind<Space> {
  named(`a ${_tag}`, o.name, o.version);
  if ([...METATYPES, ...ARCHETYPES, 'versioned', 'product'].includes(o.name))
    throw new Error(`${o.name} is the kernel's own name`);
  const all = [...(o.from ?? []).flatMap((k) => k.rules), ...(o.rules ?? [])].map(parseRule);
  const rules = [...new Map(all.map((r) => [textOf(r), r])).entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, r]) => r);
  return { _tag, name: o.name, version: o.version, rules };
}

/** Declares a domain of your own, such as `clinical`, with what a value in it has to say. */
export const metatype = (o: KindOptions): Kind<'metatype'> => kind('metatype', o);
/** Declares a shape of your own, such as `address`. How its records merge stays the kernel's to say. */
export const archetype = (o: KindOptions): Kind<'archetype'> => kind('archetype', o);

/** Reads a user's metatype or archetype from data that came from elsewhere, or throws with the reason. */
export function parseKind(x: unknown): Kind {
  if (!isObject(x) || !only(x, '_tag', 'name', 'version', 'rules') || !Array.isArray(x['rules']))
    throw new Error('a metatype or an archetype of a user has a name, a version and rules');
  const { _tag, name, version, rules } = x;
  if (_tag !== 'metatype' && _tag !== 'archetype')
    throw new Error(`${said(x)} is neither a metatype nor an archetype`);
  return kind(_tag, {
    name: String(name),
    version: Number(version),
    rules: rules.map(parseRule),
  });
}

function parseRule(x: unknown): Rule {
  const bad = (): never => {
    throw new Error(`rule ${said(x)} is not one of has, among, within`);
  };
  if (!isObject(x) || typeof x['field'] !== 'string') return bad();
  const { _tag, field, values, min, max, ...rest } = x;
  if (Object.keys(rest).length > 0) return bad();
  const end = (n: unknown): n is number | undefined => n === undefined || Number.isFinite(n);
  if (_tag === 'has' && only(x, '_tag', 'field')) return has(field);
  if (_tag === 'among' && Array.isArray(values) && values.every((v) => typeof v === 'string'))
    return only(x, '_tag', 'field', 'values') ? among(field, values) : bad();
  if (_tag === 'within' && values === undefined && end(min) && end(max))
    return within(field, {
      ...(min !== undefined && { min }),
      ...(max !== undefined && { max }),
    });
  return bad();
}

/** Why a body breaks a rule of one of these kinds, or `null`. */
export function bodyRefusal(kinds: readonly Kind[], body: unknown): string | null {
  for (const k of kinds)
    for (const rule of k.rules) {
      const { field } = rule;
      const value = isObject(body) && Object.hasOwn(body, field) ? body[field] : undefined;
      const why = match(rule, {
        has: () => (value === undefined ? 'is missing' : null),
        among: ({ values }) =>
          value === undefined || values.some((v) => v === value)
            ? null
            : `is not one of ${values.join(', ')}`,
        within: ({ min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY }) =>
          value === undefined || (typeof value === 'number' && value >= min && value <= max)
            ? null
            : 'is outside its range',
      });
      if (why) return `${field} ${why}, which ${k.name}@${k.version} asks for`;
    }
  return null;
}

// Concepts.

/** One field of what a record holds. `text`, `number` and `flag` make one. */
export type Field =
  | {
      readonly type: 'string';
      readonly oneOf?: readonly string[];
      readonly optional?: boolean;
    }
  | {
      readonly type: 'number';
      readonly min?: number;
      readonly max?: number;
      readonly optional?: boolean;
    }
  | { readonly type: 'boolean'; readonly optional?: boolean };

/** Fields by name. */
export type Fields = Readonly<Record<string, Field>>;

/** A text, or one of the texts given. */
export const text = <const O extends Omit<Extract<Field, { type: 'string' }>, 'type'> = object>(
  options?: O,
): { readonly type: 'string' } & O => ({ type: 'string', ...(options as O) });
/** A number, in the range given. */
export const number = <const O extends Omit<Extract<Field, { type: 'number' }>, 'type'> = object>(
  options?: O,
): { readonly type: 'number' } & O => ({ type: 'number', ...(options as O) });
/** Yes or no. */
export const flag = <const O extends Omit<Extract<Field, { type: 'boolean' }>, 'type'> = object>(
  options?: O,
): { readonly type: 'boolean' } & O => ({ type: 'boolean', ...(options as O) });

/** A relation along a role: `one` where this record names the other, `many` where the others name this one. */
export interface Link {
  readonly kind: 'one' | 'many';
  /** The other concept, by its name among those declared together. */
  readonly concept: string;
  readonly role: string;
}

/** Relations by name. */
export type Links = Readonly<Record<string, Link>>;

/** This record names one of the other concept. */
export const one = <const C extends string, const R extends string>(
  concept: C,
  role: R,
): { readonly kind: 'one'; readonly concept: C; readonly role: R } => ({
  kind: 'one',
  concept,
  role,
});
/** Records of the other concept name this one. */
export const many = <const C extends string, const R extends string>(
  concept: C,
  role: R,
): { readonly kind: 'many'; readonly concept: C; readonly role: R } => ({
  kind: 'many',
  concept,
  role,
});

/** A concept with what its records hold and how they relate. `concept` makes one. */
export interface Declared<
  F extends Fields = Fields,
  L extends Links = Links,
  A extends Archetype = Archetype,
> {
  readonly concept: Omit<Concept, 'archetype'> & { readonly archetype: A };
  readonly fields: F;
  readonly relations: L;
}

/** What a concept is made of. */
export interface ConceptOptions<F, L, A> {
  readonly name: string;
  readonly version: number;
  readonly metatype: Metatype | MetatypeName;
  readonly archetype: A;
  /** The metatypes and archetypes of users that its records keep to as well. */
  readonly kinds?: readonly Kind[];
  readonly fields: F;
  readonly relations?: L;
}

/** Declares a concept, or throws with what is wrong in it. */
export function concept<
  const F extends Fields,
  const A extends Archetype | ArchetypeName,
  const L extends Links = Record<never, never>,
>(o: ConceptOptions<F, L, A>): Declared<F, L, Extract<Parsed<A>, Archetype>> {
  named('a concept', o.name, o.version);
  const relations = (o.relations ?? {}) as L;
  for (const name of [...Object.keys(o.fields), ...Object.keys(relations)])
    if (!PART.test(name)) throw new Error(`${o.name}: ${name} cannot name a field or a relation`);
  const twice = Object.keys(relations).find((name) => Object.hasOwn(o.fields, name));
  if (twice) throw new Error(`${o.name}: ${twice} is both a field and a relation`);
  const kinds = kindsOf(o.name, o.kinds ?? []);
  for (const k of kinds)
    for (const rule of k.rules) {
      const why = ruleRefusal(rule, o.fields);
      if (why)
        throw new Error(`${o.name}: ${rule.field} ${why}, which ${k.name}@${k.version} asks for`);
    }
  const roles = [
    ...new Set(Object.values(relations).flatMap((r) => (r.kind === 'one' ? [r.role] : []))),
  ];
  return {
    concept: {
      name: o.name,
      version: o.version,
      metatype: parseMetatype(o.metatype),
      archetype: parseArchetype(o.archetype) as Extract<Parsed<A>, Archetype>,
      roles: roles.sort(),
      ...(kinds.length > 0 && { kinds }),
    },
    fields: o.fields,
    relations,
  };
}

/** Kinds as a set, in one order. */
function kindsOf(concept: string, given: readonly Kind[]): Kind[] {
  const byKey = new Map<string, Kind>();
  for (const k of given) {
    const key = `${k._tag} ${k.name}@${k.version}`;
    const other = byKey.get(key);
    if (other && textOf(other) !== textOf(k))
      throw new Error(`${concept}: ${k.name}@${k.version} is declared in two ways`);
    byKey.set(key, parseKind(k));
  }
  return [...byKey].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, k]) => k);
}

/** Why no record with these fields could keep the rule, or `null`. */
function ruleRefusal(rule: Rule, fields: Fields): string | null {
  const f = Object.hasOwn(fields, rule.field) ? fields[rule.field] : undefined;
  if (!f) return 'is no field';
  return match(rule, {
    has: () => (f.optional ? 'is optional' : null),
    among: () => (f.type === 'string' ? null : 'is no text'),
    within: () => (f.type === 'number' ? null : 'is no number'),
  });
}

/** What a concept adds to the one it is made from. */
export interface Extension<F, L> {
  readonly name: string;
  readonly version: number;
  readonly kinds?: readonly Kind[];
  readonly fields?: F;
  readonly relations?: L;
}

/**
 * A concept with all that another has, and more. It keeps the metatype, the archetype and every rule, and
 * changes no field or relation, so a reader of the first can read the second.
 */
export function extend<
  F extends Fields,
  L extends Links,
  A extends Archetype,
  const G extends Fields = Record<never, never>,
  const M extends Links = Record<never, never>,
>(base: Declared<F, L, A>, more: Extension<G, M>): Declared<F & G, L & M, A> {
  const held = [...Object.keys(base.fields), ...Object.keys(base.relations)];
  const added = [...Object.keys(more.fields ?? {}), ...Object.keys(more.relations ?? {})];
  const again = added.find((name) => held.includes(name));
  if (again) throw new Error(`${more.name}: ${base.concept.name} has ${again} already`);
  return concept({
    name: more.name,
    version: more.version,
    metatype: base.concept.metatype,
    archetype: base.concept.archetype,
    kinds: [...(base.concept.kinds ?? []), ...(more.kinds ?? [])],
    fields: { ...base.fields, ...more.fields } as F & G,
    relations: { ...base.relations, ...more.relations } as L & M,
  }) as unknown as Declared<F & G, L & M, A>;
}

/** The text of a declaration, the same for the same content however it was written. Hash it to name it. */
export const declarationText = (d: Declared | Kind | Archetype | Metatype): string => textOf(d);

function textOf(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(textOf).join(',')}]`;
  if (!isObject(x)) return JSON.stringify(x);
  const entries = Object.entries(x).filter(([, v]) => v !== undefined);
  return `{${entries
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${textOf(v)}`)
    .join(',')}}`;
}

// Entities and their relations.

/** Concepts declared together, each under the name that relations call it by. */
export type Declarations = Readonly<Record<string, Declared>>;

/** Relations followed one after the other, as one. `path` makes one. */
export interface Path {
  readonly from: string;
  readonly to: string;
  /** `many` when any of its steps is. */
  readonly kind: 'one' | 'many';
  readonly steps: readonly Link[];
}

/** The relations of these names, each from where the last one led. None at all leads from a concept to itself. */
export function path(all: Declarations, from: string, ...names: readonly string[]): Path {
  let at = from;
  const steps: Link[] = [];
  if (!Object.hasOwn(all, at)) throw new Error(`${at} is not declared`);
  for (const name of names) {
    const { relations } = all[at] as Declared;
    const link = Object.hasOwn(relations, name) ? relations[name] : undefined;
    if (!link) throw new Error(`${at} has no relation ${name}`);
    if (!Object.hasOwn(all, link.concept)) throw new Error(`${link.concept} is not declared`);
    steps.push(link);
    at = link.concept;
  }
  return { from, to: at, kind: kindOfSteps(steps), steps };
}

const kindOfSteps = (steps: readonly Link[]): 'one' | 'many' =>
  steps.some((s) => s.kind === 'many') ? 'many' : 'one';

/** One path and then another, which begins where the first ends. */
export function andThen(first: Path, next: Path): Path {
  if (first.to !== next.from)
    throw new Error(`a path to ${first.to} is not followed by one from ${next.from}`);
  const steps = [...first.steps, ...next.steps];
  return { from: first.from, to: next.to, kind: kindOfSteps(steps), steps };
}

/** The records that a path leads to from one record, each once. It reads every record given, also replaced ones. */
export function follow(all: Declarations, records: readonly Rec[], start: Rec, along: Path): Rec[] {
  const keyOf = (name: string): string => {
    const c = (all[name] as Declared).concept;
    return `${c.name}@${c.version}`;
  };
  if (start.concept !== keyOf(along.from)) return [];
  let at: readonly Rec[] = [start];
  for (const step of along.steps) {
    const key = keyOf(step.concept);
    const ids = new Set(at.map((r) => r.id));
    const named = new Set(
      at.flatMap((r) => r.refs.filter((x) => x.role === step.role).map((x) => x.target)),
    );
    at = records.filter(
      (r) =>
        r.concept === key &&
        (step.kind === 'one'
          ? named.has(r.id)
          : r.refs.some((x) => x.role === step.role && ids.has(x.target))),
    );
  }
  return [...at];
}
