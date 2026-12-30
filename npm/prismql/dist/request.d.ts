/**
 * Requests as typed JSON. `parseRequest` is closed: an unknown key, operator or operation is
 * refused by name, on the asking side and again on the answering side, so both read one language.
 * Nothing in a request is code and `include` is bounded, so every request ends.
 *
 * @module
 */
import { type Field, type Model, type Schema } from './schema.js';
export { RequestError } from './guard.js';
/** A value that a field or column can hold. */
export type Scalar = string | number | boolean;
/** A test on one field or column. Every key given must hold. */
export interface Test {
    readonly equals?: Scalar;
    readonly not?: Scalar;
    readonly in?: readonly Scalar[];
    readonly notIn?: readonly Scalar[];
    readonly lt?: number | string;
    readonly lte?: number | string;
    readonly gt?: number | string;
    readonly gte?: number | string;
    readonly contains?: string;
    readonly startsWith?: string;
    readonly endsWith?: string;
    /** Whether an optional field has a value. */
    readonly isSet?: boolean;
}
/** A filter: field tests, relation tests, and AND, OR and NOT of filters. */
export interface Where {
    readonly AND?: readonly Where[];
    readonly OR?: readonly Where[];
    readonly NOT?: Where;
    readonly [name: string]: unknown;
}
/** A test on a relation. `some` asks for a record; `none` and `every` ask for an absence. */
export interface RelationTest {
    readonly some?: Where;
    readonly none?: Where;
    readonly every?: Where;
}
/** The related rows a read brings along. */
export type Include = {
    readonly [relation: string]: true | {
        readonly include?: Include;
    };
};
/** How a read is answered, common to every read. */
export interface ReadOptions {
    /** Records stamped at or before this time only. */
    readonly asOf?: number;
    /** `live` (the default) hides replaced and ended records; `all` returns them with their marks. */
    readonly versions?: 'live' | 'all';
    /** Answer over the cut of the close of this name. */
    readonly under?: string;
    /** Answer from what this device holds now, marked as such, and wait for nothing. */
    readonly asHeld?: boolean;
}
/** What `findMany` takes. */
export interface FindManyArgs extends ReadOptions {
    readonly where?: Where;
    readonly select?: Readonly<Record<string, true>>;
    readonly include?: Include;
    readonly orderBy?: readonly Readonly<Record<string, 'asc' | 'desc'>>[];
    readonly take?: number;
}
/** What `findUnique` takes. */
export interface FindUniqueArgs {
    /** `{ id }`, or one declared unique field. */
    readonly where: Readonly<Record<string, Scalar>>;
    readonly asHeld?: boolean;
}
/** What `aggregate` takes. */
export interface AggregateArgs extends ReadOptions {
    readonly where?: Where;
    readonly _count?: true;
    readonly _sum?: Readonly<Record<string, true>>;
    readonly _avg?: Readonly<Record<string, true>>;
    readonly _min?: Readonly<Record<string, true>>;
    readonly _max?: Readonly<Record<string, true>>;
}
/** What `groupBy` takes: an aggregate, and the columns to group by. */
export interface GroupByArgs extends AggregateArgs {
    readonly by: readonly string[];
}
/** What `create` takes: the entity, and the record's fields. */
export interface CreateArgs {
    readonly data: Readonly<Record<string, unknown>> & {
        readonly entity: string;
    };
}
/** What `update` takes. It adds a record that replaces the one named. */
export interface UpdateArgs {
    /** The record replaced, and any siblings the same change settles. */
    readonly where: {
        readonly id: string;
        readonly alsoReplaces?: readonly string[];
    };
    readonly data: Readonly<Record<string, unknown>>;
}
/** What `updateMany` takes. It adds a new version of each current one that matches. */
export interface UpdateManyArgs {
    readonly where?: Where;
    readonly data: Readonly<Record<string, unknown>>;
    /** Always `true`: it acts on what this device holds now, which may not be all there is. */
    readonly asHeld: true;
}
/** What `upsert` takes. It adds a new version of the entity's current one, or its first. */
export interface UpsertArgs {
    readonly where: {
        readonly entity: string;
    };
    readonly create: Readonly<Record<string, unknown>>;
    readonly update: Readonly<Record<string, unknown>>;
}
/** What `delete` takes. It adds a record that ends the one named. */
export interface DeleteArgs {
    readonly where: {
        readonly id: string;
    };
    /** The id of the request it answers, for a concept whose `delete` names one. */
    readonly request?: string;
}
/** One operation on one concept, as JSON. */
export type Request = {
    readonly op: 'findMany';
    readonly concept: string;
    readonly args: FindManyArgs;
} | {
    readonly op: 'findUnique';
    readonly concept: string;
    readonly args: FindUniqueArgs;
} | {
    readonly op: 'aggregate';
    readonly concept: string;
    readonly args: AggregateArgs;
} | {
    readonly op: 'groupBy';
    readonly concept: string;
    readonly args: GroupByArgs;
} | {
    readonly op: 'create';
    readonly concept: string;
    readonly args: CreateArgs;
} | {
    readonly op: 'update';
    readonly concept: string;
    readonly args: UpdateArgs;
} | {
    readonly op: 'updateMany';
    readonly concept: string;
    readonly args: UpdateManyArgs;
} | {
    readonly op: 'upsert';
    readonly concept: string;
    readonly args: UpsertArgs;
} | {
    readonly op: 'delete';
    readonly concept: string;
    readonly args: DeleteArgs;
};
/** The name of an operation. */
export type Op = Request['op'];
/** Every operation's name. */
export declare const OPS: readonly Op[];
/** A request that only reads. */
export type ReadRequest = Extract<Request, {
    op: 'findMany' | 'findUnique' | 'aggregate' | 'groupBy';
}>;
/** What `asks` says of a request for every record about its entity, up to the time it was made. */
export declare const EVERYTHING = "everything";
/** The same in the request's refs, where a record's id would stand. It is no id, and stays readable once the request is closed. */
export declare const ALL = "*";
/** How deep relations nest in one request. */
export declare const MAX_DEPTH = 4;
/** Row columns a filter or an order may name, beside the concept's fields. */
export declare const SCALAR_COLUMNS: Readonly<Record<string, Field>>;
/** The field or column a filter or an order names. */
export declare const columnOf: (m: Model, name: string) => Field | undefined;
/** The tests a field of this type takes. */
export declare const testsOf: (type: Field["type"]) => readonly string[];
/** The model a relation leads to. */
export declare const relationTarget: (schema: Schema, m: Model, name: string) => Model | undefined;
/** Reads a request, or throws a `RequestError` that names what is not in the language. */
export declare function parseRequest(schema: Schema, x: unknown): Request;
