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
import type { Concept, Rec } from './macer.js';
/** A case of a tagged union, by its name. */
export interface Tag<Name extends string = string> {
    readonly _tag: Name;
}
/** One handler for each case of the union `U`. */
export type Cases<U extends Tag, B> = {
    readonly [Name in U['_tag']]: (value: Extract<U, Tag<Name>>) => B;
};
/** Runs the handler of the case a value is. Leaving out a case is a type error. */
export declare const match: <U extends Tag, B>(value: U, cases: Cases<U, B>) => B;
/** The names of the kernel's plain metatypes. */
export type MetatypeName = 'temporal' | 'monetary' | 'medical' | 'cadastral' | 'organisational' | 'electoral' | 'cryptographic';
/** The names of the kernel's plain archetypes. */
export type ArchetypeName = 'ephemeral' | 'numerical' | 'monoidal' | 'categorical' | 'algebraic' | 'least' | 'any' | 'every' | 'ranked';
/** The kernel's plain metatypes, in the order of their wire indices. */
export declare const METATYPES: readonly MetatypeName[];
/** The kernel's plain archetypes, from the oldest on. */
export declare const ARCHETYPES: readonly ArchetypeName[];
type Plain<Name extends string> = Name extends string ? Tag<Name> : never;
/** Several domains at once: a value keeps the invariants of each. `allOf` makes one. */
export interface AllOf extends Tag<'allOf'> {
    readonly parts: readonly Plain<MetatypeName>[];
}
/** The domain a value belongs to, with that domain's invariants (ADR-37 §4, ADR-43). */
export type Metatype = Plain<MetatypeName> | AllOf;
/** A record of named parts, each merged its own way. `product` makes one. */
export interface Product<P extends Readonly<Record<string, Shape>> = Readonly<Record<string, Shape>>> extends Tag<'product'> {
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
/** Valid until a time: a presence, a lease, a grant. */
export declare const ephemeral: Tag<'ephemeral'>;
/** A measured quantity, each its own record. */
export declare const numerical: Tag<'numerical'>;
/** Combines with an identity: a tally, a debit. */
export declare const monoidal: Tag<'monoidal'>;
/** Objects and arrows that compose: the states of a request, a reporting line. */
export declare const categorical: Tag<'categorical'>;
/** A composite with an operation of its own: a set, an interval, a polygon. */
export declare const algebraic: Tag<'algebraic'>;
/** The least of numbers: the earliest day, the lowest offer. */
export declare const least: Tag<'least'>;
/** True once one record says so: a fault that anyone reported. */
export declare const any: Tag<'any'>;
/** True while every record says so: a room that all have left. */
export declare const every: Tag<'every'>;
/** An object with a number in `rank`: the one of the highest rank. */
export declare const ranked: Tag<'ranked'>;
/** A plain name as the case it stands for, and any other value as it is. */
export type Parsed<A> = A extends string ? Tag<A> : A;
/** A concept with versions, of any shape. */
export declare const versioned: <const S extends Shape | ArchetypeName>(of: S) => Versioned<Extract<Parsed<S>, Shape>>;
/** Parts by name, each merged by its own archetype. */
export declare const product: <const P extends Readonly<Record<string, Shape | ArchetypeName>>>(parts: P) => Product<{ readonly [K in keyof P]: Extract<Parsed<P[K]>, Shape>; }>;
/** Domains together. The order they are given in, and one given twice, change nothing. */
export declare const allOf: (first: Metatype | MetatypeName, ...more: readonly (Metatype | MetatypeName)[]) => Metatype;
/** Whether records of this archetype have versions, so that a later one may take the place of an earlier. */
export declare const hasVersions: (a: Archetype | ArchetypeName) => boolean;
/** Reads an archetype, from a plain name or from data that came from elsewhere, or throws with the reason. */
export declare function parseArchetype(x: unknown): Archetype;
/** Reads a metatype, from a plain name or from data that came from elsewhere, or throws with the reason. */
export declare function parseMetatype(x: unknown): Metatype;
/** What a user's metatype or archetype asks of a record. It narrows what a record may hold, and nothing else. */
export type Rule = (Tag<'has'> & {
    readonly field: string;
}) | (Tag<'among'> & {
    readonly field: string;
    readonly values: readonly string[];
}) | (Tag<'within'> & {
    readonly field: string;
    readonly min?: number;
    readonly max?: number;
});
/** The field is there in every record. */
export declare const has: (field: string) => Rule;
/** The field, where a record has it, holds one of these texts. */
export declare const among: (field: string, values: readonly string[]) => Rule;
/** The field, where a record has it, holds a number from `min` to `max`. */
export declare const within: (field: string, range: {
    readonly min?: number;
    readonly max?: number;
}) => Rule;
/** A metatype or an archetype that a user declares, beside the kernel's. */
export interface Kind<Space extends 'metatype' | 'archetype' = 'metatype' | 'archetype'> extends Tag<Space> {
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
/** Declares a domain of your own, such as `clinical`, with what a value in it has to say. */
export declare const metatype: (o: KindOptions) => Kind<"metatype">;
/** Declares a shape of your own, such as `address`. How its records merge stays the kernel's to say. */
export declare const archetype: (o: KindOptions) => Kind<"archetype">;
/** Reads a user's metatype or archetype from data that came from elsewhere, or throws with the reason. */
export declare function parseKind(x: unknown): Kind;
/** Why a body breaks a rule of one of these kinds, or `null`. */
export declare function bodyRefusal(kinds: readonly Kind[], body: unknown): string | null;
/** One field of what a record holds. `text`, `number` and `flag` make one. */
export type Field = {
    readonly type: 'string';
    readonly oneOf?: readonly string[];
    readonly optional?: boolean;
} | {
    readonly type: 'number';
    readonly min?: number;
    readonly max?: number;
    readonly optional?: boolean;
} | {
    readonly type: 'boolean';
    readonly optional?: boolean;
};
/** Fields by name. */
export type Fields = Readonly<Record<string, Field>>;
/** A text, or one of the texts given. */
export declare const text: <const O extends Omit<Extract<Field, {
    type: "string";
}>, "type"> = object>(options?: O) => {
    readonly type: "string";
} & O;
/** A number, in the range given. */
export declare const number: <const O extends Omit<Extract<Field, {
    type: "number";
}>, "type"> = object>(options?: O) => {
    readonly type: "number";
} & O;
/** Yes or no. */
export declare const flag: <const O extends Omit<Extract<Field, {
    type: "boolean";
}>, "type"> = object>(options?: O) => {
    readonly type: "boolean";
} & O;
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
export declare const one: <const C extends string, const R extends string>(concept: C, role: R) => {
    readonly kind: "one";
    readonly concept: C;
    readonly role: R;
};
/** Records of the other concept name this one. */
export declare const many: <const C extends string, const R extends string>(concept: C, role: R) => {
    readonly kind: "many";
    readonly concept: C;
    readonly role: R;
};
/** A concept with what its records hold and how they relate. `concept` makes one. */
export interface Declared<F extends Fields = Fields, L extends Links = Links, A extends Archetype = Archetype> {
    readonly concept: Omit<Concept, 'archetype'> & {
        readonly archetype: A;
    };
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
export declare function concept<const F extends Fields, const A extends Archetype | ArchetypeName, const L extends Links = Record<never, never>>(o: ConceptOptions<F, L, A>): Declared<F, L, Extract<Parsed<A>, Archetype>>;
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
export declare function extend<F extends Fields, L extends Links, A extends Archetype, const G extends Fields = Record<never, never>, const M extends Links = Record<never, never>>(base: Declared<F, L, A>, more: Extension<G, M>): Declared<F & G, L & M, A>;
/** The text of a declaration, the same for the same content however it was written. Hash it to name it. */
export declare const declarationText: (d: Declared | Kind | Archetype | Metatype) => string;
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
export declare function path(all: Declarations, from: string, ...names: readonly string[]): Path;
/** One path and then another, which begins where the first ends. */
export declare function andThen(first: Path, next: Path): Path;
/** The records that a path leads to from one record, each once. It reads every record given, also replaced ones. */
export declare function follow(all: Declarations, records: readonly Rec[], start: Rec, along: Path): Rec[];
export {};
