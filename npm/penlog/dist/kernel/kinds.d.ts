/**
 * One definition for each kind of record: the reader that the door uses, the types of what is written and read, and the
 * columns to pack. What a kind takes stays as it is under its name, so a build can hold it to what was saved of it.
 *
 * @module
 */
import { type Archetype, type ArchetypeName, type Parsed, type Rec } from '@cosys/meta';
import type { Content, Draft } from './sealed.js';
import type { Shape, Shapes } from './tile.js';
/** What Zod, Valibot, ArkType and others give alike (standardschema.dev), as far as it is used here. */
export interface Schema<In = unknown, Out = In> {
    readonly '~standard': {
        readonly version: 1;
        readonly vendor: string;
        readonly validate: (value: unknown) => Read<Out> | Promise<Read<Out>>;
        readonly types?: {
            readonly input: In;
            readonly output: Out;
        } | undefined;
        /** A schema that can describe itself is compared by its description as well as by its samples. */
        readonly jsonSchema?: {
            readonly input: (options: {
                readonly target: 'draft-2020-12';
            }) => Record<string, unknown>;
        };
    };
}
type Read<Out> = {
    readonly value: Out;
    readonly issues?: undefined;
} | {
    readonly issues: readonly {
        readonly message: string;
        readonly path?: readonly (PropertyKey | {
            readonly key: PropertyKey;
        })[] | undefined;
    }[];
};
/** What a draft of this kind holds. */
export interface DraftOf<In> {
    readonly entity: string;
    readonly body: In;
    /** Now, in milliseconds, when left out. */
    readonly stamp?: number;
    readonly refs?: Rec['refs'];
}
/** A record that was opened, with the body that its kind reads. */
export type RecOf<Out> = Omit<Rec, 'body'> & {
    readonly body: Out;
};
/**
 * A kind of record, as `kind` defines it. Give it to `kindsOf` to open a log that takes it, and to `records`
 * to read and write its records with their types.
 */
export interface Kind<In = never, Out = unknown, A extends Archetype | undefined = Archetype | undefined> {
    /** Its name and version, as in `reading@1`. */
    readonly concept: string;
    /** A record of it to append. The door reads the body before it is sealed. */
    readonly draft: (d: DraftOf<In>) => Draft;
    /** Reads a body, or throws a `PenError` that says what is wrong with it. */
    readonly read: (body: unknown) => Out;
    readonly shape?: Shape;
    /** Whether a record of it can be ended by another that has no body. */
    readonly delete?: boolean;
    /** Whether a record of it is written open. */
    readonly plain?: boolean;
    /** Whether a model reads its text, or wrote it. */
    readonly agentic?: boolean;
    /** The kind that a whole body is read with, when a record of this one may hold only what changed (`withDiffs`). */
    readonly diffs?: Kind<In, Out, A>;
    /** How its records of one entity merge. */
    readonly archetype?: A;
    /** What a build keeps of it. */
    readonly described: Described;
}
/** What is saved of a kind: how its schema describes itself, and what it made of its samples. */
export interface Described {
    /** A JSON Schema of what it takes. */
    readonly schema: unknown;
    readonly samples: readonly Sample[];
    /** There when a record of it can be ended. */
    readonly delete?: true;
    /** There when a record of it is written open. */
    readonly plain?: true;
    /** There when a model reads its text, or wrote it. */
    readonly agentic?: true;
    /** How its records of one entity merge, when it says so. */
    readonly archetype?: Archetype;
}
/**
 * What a kind made of one of its samples. A build that saved it can tell when the kind begins to read the
 * same body differently.
 */
export interface Sample {
    readonly given: unknown;
    /** What was read of it, or that it is refused. */
    readonly reads: unknown;
    readonly refused?: true;
}
/**
 * Defines a kind. Give samples of what it takes and of what it refuses. A rule that a schema cannot describe, such as
 * Zod's `refine`, is held to them alone.
 *
 * A body with a field that the schema would leave out is refused, so that nothing is lost without a word.
 */
export declare function kind<In, Out, const A extends Archetype | ArchetypeName | undefined = undefined>(concept: string, o: {
    readonly body: Schema<In, Out>;
    /** Fields that get a packed column. */
    readonly shape?: Shape;
    readonly samples: readonly [unknown, ...unknown[]];
    /** Leaves out the fields that the schema does not know, where a body that has one is refused otherwise. */
    readonly dropsUnknown?: boolean;
    /**
     * Lets in a record whose body is `null`, which is how `delete` of `@cosys/prismql` ends another. It is refused
     * otherwise, as the schema refuses it. The log itself refuses one that names no request to delete.
     */
    readonly delete?: boolean;
    /**
     * Writes its records open in a sealed log: signed, and not encrypted. A first read is about three times as fast over
     * thousands of records, since nothing has to be opened. **Such a record can never be redacted**, and whoever has its tile can read it, a mailbox too. So a kind that can be
     * about a person is best left without it. Say nothing, and its records are encrypted.
     */
    readonly plain?: boolean;
    /**
     * For a kind whose text a model will read, or a model wrote. Once the schema has read a body, and before it is encrypted,
     * characters that nobody can see are taken out of its text, and the marks that models read as their own are broken with a
     * space. Words that read as orders are kept, as `parseWords` tells.
     */
    readonly agentic?: boolean;
    /**
     * How its records of one entity merge: `versioned('categorical')`, `'monoidal'`, or a `product` of parts. `value` of `records` then gives what
     * they come to, and a body that cannot be merged so is refused. Only a kind with versions, or one that leaves this out, has `replace`.
     */
    readonly archetype?: A;
    /** A JSON Schema of the body, for a schema that cannot give its own. */
    readonly describes?: Readonly<Record<string, unknown>>;
}): Kind<In, Out, ArchetypeOf<A>>;
/** The archetype of a kind by what it was given: a plain name stands for its case. */
type ArchetypeOf<A> = A extends undefined ? undefined : Extract<Parsed<A>, Archetype>;
/**
 * For `PenLog.open`, sealed or not: the reader of these kinds and no others, the columns of each, and which are written open. Changes of
 * membership, seals and stamps are known without a kind, with an empty body.
 */
export declare function kindsOf(kinds: readonly Kind[]): {
    readonly content: (concept: string, given: Content) => Content | null;
    readonly shapes: Shapes;
    readonly plain: ReadonlySet<string>;
    readonly diffs?: ReadonlyMap<string, (body: unknown) => unknown>;
};
/** What is used of a codec of `@cosys/macer`. */
export interface ConceptCodec {
    fromJson(json: unknown): unknown;
    toJson(value: never): unknown;
    valid(value: never): boolean;
}
/**
 * For `PenLog.open`, sealed or not: a door that reads each concept with its codec, such as `CONCEPTS` of `@cosys/macer`, whose
 * types and checks are written from the Lean spec. A record that ends another has no body, and is let through.
 */
export declare const contentOfCodecs: (codecs: Readonly<Record<string, ConceptCodec>>) => (concept: string, { entity, body }: Content) => Content | null;
/**
 * What to save of these kinds, in a file beside them. Add to it, and change nothing in it. A kind whose schema cannot
 * describe itself is a `PenError`.
 */
export declare const describedKinds: (kinds: readonly Kind[]) => Record<string, Described>;
/**
 * What differs from what was saved, in words, for a test that expects none. Records are never rewritten, so a kind that
 * is saved must go on reading as it did, and stay.
 */
export declare function changedKinds(kinds: readonly Kind[], saved: Readonly<Record<string, Described>>): string[];
export {};
