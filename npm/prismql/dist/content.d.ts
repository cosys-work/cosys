/**
 * A schema as the door of a sealed log. PenLog asks for a function that reads what is in each record, and a schema already
 * says that, so `PenLog.open({ ..., content: contentOf(schema) })` holds both to one definition.
 *
 * @module
 */
import { type Schema } from './schema.js';
/** What of a record is sealed. */
interface Content {
    readonly entity: string;
    readonly body: unknown;
}
/** Reads what a record of this schema holds. It throws for what does not fit, and gives `null` for another concept. */
export declare function contentOf(schema: Schema): (concept: string, given: Content) => Content | null;
export {};
