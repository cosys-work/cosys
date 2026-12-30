/**
 * Search by meaning. An embedding is a record of its own that points at the record it was made from, so
 * it is shared, sealed, redacted and searched as any other. The model is the caller's.
 *
 * @module
 */
import type { Rec } from '@cosys/meta';
import { type Readable } from '../kernel/log.js';
import type { Shapes } from '../kernel/tile.js';
import { type Among, type AnyVersion, type AsHeld, type Current, type Now, type Settled } from './answer.js';
import { type Hit, type Metric, type Quick } from './vectors.js';
/** The concept of a record that holds the vector of a text in another record. */
export declare const EMBEDDING = "embedding@1";
/** A model, run here or behind a service. What it is given leaves the log, so choose where it runs. */
export interface Embedder {
    /** Names the model and its version. Vectors of two models are never compared. */
    readonly model: string;
    /** How many numbers a vector has. */
    readonly size: number;
    /** `cosine` when absent. */
    readonly metric?: Metric;
    /** One vector for each text. Some models treat a question and a text to be found differently. */
    embed(texts: readonly string[], use: 'record' | 'query'): Promise<readonly ArrayLike<number>[]>;
}
/** The shape that gives this model's vectors a packed column. Spread it into the log's `shapes`. */
export declare const embeddingShapes: ({ size }: Pick<Embedder, "size">) => Shapes;
/** An embedding still to be added: with an id and an author in a `Log`, as it is in a `SealedLog`. */
export type EmbeddingDraft = Omit<Rec, 'id' | 'author'>;
/**
 * Embeddings for the records of a concept that have none from this model yet. Add them to the log, and
 * call again until it gives none. Made twice, on two devices, they do no harm.
 */
export declare function embeddingsFor(log: Readable, q: {
    readonly embedder: Embedder;
    readonly concept: string;
    /** What to embed of a record: one text, several for a long one, or `null` for nothing. */
    readonly textOf: (r: Rec) => string | readonly string[] | null;
    /** Records to take at most. 256 when absent. */
    readonly most?: number;
}): Promise<EmbeddingDraft[]>;
/**
 * What to look for by meaning, and among which records. Only records that were embedded with the same model
 * can be found.
 */
export interface SearchQuery extends Omit<Among, 'to'>, Current {
    readonly embedder: Embedder;
    /** The concept of the records to find. */
    readonly concept: string;
    /** What to look for: a text, or a vector of the same model. */
    readonly like: string | ArrayLike<number>;
    /** Stamps up to and with this. */
    readonly until?: number;
}
/** A record found by meaning, with how far its text was from what was looked for. */
export interface Found extends Hit {
    /** The record found, not its embedding. */
    readonly id: string;
    /** Which of the record's texts was near. */
    readonly part: number;
}
/** The `k` records most like it. A nearer one may still arrive. */
export declare function similar(log: Readable, q: SearchQuery & Quick & {
    readonly k: number;
}): Promise<AsHeld<Found[]>>;
/** A search by meaning for everything at most `distance` away, in the measure of the embedder. */
export interface AlikeQuery extends SearchQuery {
    readonly distance: number;
}
/**
 * Every text at most this far away, nearest first. A later record adds to them and takes none back,
 * unless only the current ones are asked for.
 */
export declare function alike(log: Readable, q: AlikeQuery & Now): Promise<AsHeld<Found[]>>;
export declare function alike(log: Readable, q: AlikeQuery & AnyVersion): Promise<Settled<Found[]>>;
export declare function alike(log: Readable, q: AlikeQuery): Promise<Settled<Found[]> | AsHeld<Found[]>>;
