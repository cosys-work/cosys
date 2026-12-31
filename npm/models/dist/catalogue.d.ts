/**
 * The models, with their sizes and digests.
 *
 * @module
 */
import type { FileSource, Model, ModelFile, ModelInput } from './model.js';
/** A model in the catalogue: what it reads, and where each file was published. */
export interface CatalogueModel extends Model<ModelFile & {
    readonly source: FileSource;
}> {
    readonly reads: readonly ModelInput[];
}
/**
 * One model in two downloads: Gemma 4 E2B for text, and its projector, which lets the same model read
 * images and sound. The digests are the registry's own, read at the commit each file is pinned at.
 */
export declare const MODELS: readonly CatalogueModel[];
/** The licence of every model in the list, and the file name to serve it under beside them. */
export declare const LICENCE: {
    readonly name: string;
    readonly file: string;
};
