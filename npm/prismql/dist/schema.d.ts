/**
 * A PrismQL schema: MACER concepts with their fields and relations. The schema decides which
 * operations exist: a concept that allows no later record has no
 * `update`, one that declares no unique field has no `findUnique` by it.
 *
 * @module
 */
import { type Concept, type SealRule } from '@cosys/meta';
/** One field of a concept's body. */
export type Field = {
    readonly type: 'string';
    readonly oneOf?: readonly string[];
    readonly optional?: boolean;
} | {
    readonly type: 'number';
    /** Least value allowed. At zero or above, a running sum only grows. */
    readonly min?: number;
    /** Greatest value allowed. At zero or below, a running sum only falls. */
    readonly max?: number;
    readonly optional?: boolean;
} | {
    readonly type: 'boolean';
    readonly optional?: boolean;
};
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
    readonly bound?: {
        readonly field: string;
        readonly min: number;
    };
    /** Who signs a commitment on this concept. Without one, only monotone and as-held reads run. */
    readonly seal?: SealRule;
}
/** What a model has when its records have versions. */
export interface VersionedModel {
    readonly concept: {
        readonly archetype: {
            readonly _tag: 'versioned';
        };
    };
}
/** The concepts of a program, each under the name its operations go by. `defineSchema` makes one. */
export type Schema = Readonly<Record<string, Model>>;
/** The columns every row has. A field or relation may not take one of these names. */
export declare const ROW_COLUMNS: readonly ["id", "entity", "author", "stamp", "replacedBy", "endedBy", "AND", "OR", "NOT"];
/** Concepts the engine writes itself, so no schema may declare them. */
export declare const COMMITMENT = "commitment@1";
/** The concept of a signature under a commitment. The engine writes it, so no schema may declare it. */
export declare const ATTEST = "attest@1";
/**
 * A request to delete, as a concept to put in a schema: `deletionRequest: { ...deletionRequest, seal }`. It is about the same
 * entity as the records it asks for, lists them in `asks` or says `'everything'` there, and says on what basis and why. Decide in `access`, and in the log's door, who may write one.
 */
export declare const deletionRequest: {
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
        readonly reason: {
            readonly type: 'string';
        };
        /** The number of the order or the case, where there is one. */
        readonly reference: {
            readonly type: 'string';
            readonly optional: true;
        };
    };
    readonly asks: true;
};
/** Thrown when a schema cannot be served as declared. */
export declare class SchemaError extends Error {
    readonly name = "SchemaError";
}
/**
 * Checks a schema and gives it back with its literal types. A commitment must have one outcome, so
 * a seal rule needs more than half of its signers: any two majorities share a signer, and a signer
 * signs one side of a conflict (`Engine.attest`).
 */
export declare function defineSchema<const S extends Schema>(schema: S): S;
/** The model of a name, or `undefined`; never a property inherited from `Object`. */
export declare const modelOf: (schema: Schema, name: string) => Model | undefined;
/** Whether the records of a concept have versions, so that a later one may take the place of an earlier. */
export declare const isVersioned: (m: Model) => boolean;
/**
 * Whether a concept has `upsert`. A unique value is held by whichever record a commitment chooses, so there nothing can be made
 * or updated at once.
 */
export declare const canUpsert: (m: Model) => boolean;
/** Whether a concept lets a later record replace or end one. */
export declare const hasLater: (m: Model) => boolean;
/** Why a value does not fit a field, or `null`. */
export declare function valueRefusal(f: Field, v: unknown): string | null;
/** Why a body is not one of this model's, or `null`. Unknown fields are refused. */
export declare function bodyRefusal(m: Model, body: unknown): string | null;
