/**
 * The operations a schema gives, each with a JSON Schema (2020-12) of what it takes. The schemas say
 * what `parseRequest` and the engine's body check say, so a caller in another language can refuse a
 * request before sending it. `openApi` lists them as one document to generate a client from.
 *
 * @module
 */
import { type Op } from './request.js';
import { type Model, type Schema } from './schema.js';
/** A JSON Schema. */
export type JsonSchema = boolean | {
    readonly [keyword: string]: unknown;
};
/** One operation on one concept. */
export interface Operation {
    /** `reading.findMany` */
    readonly id: string;
    readonly concept: string;
    readonly op: Op;
    /** `/reading/findMany`, always a POST: the arguments are a JSON body. */
    readonly path: string;
    readonly writes: boolean;
    /** The JSON Schema of its arguments, a reference into `definitionsOf`. */
    readonly args: JsonSchema;
}
/** Whether a concept has an operation. */
export declare function allows(m: Model, op: Op): boolean;
/** Every operation the schema gives. One a concept does not allow is absent. */
export declare const operationsOf: (schema: Schema) => readonly Operation[];
/** Every JSON Schema the operations refer to, by name. */
export declare const definitionsOf: (schema: Schema) => Readonly<Record<string, JsonSchema>>;
/** What `openApi` gives: one `post` for each operation, by its path. */
export interface OpenApiDocument {
    readonly openapi: '3.1.0';
    readonly info: {
        readonly title: string;
        readonly version: string;
    };
    readonly paths: Record<string, {
        readonly post: OpenApiPost;
    }>;
    readonly components: {
        readonly schemas: Record<string, JsonSchema>;
    };
}
/** One operation in an `OpenApiDocument`. */
export interface OpenApiPost {
    readonly operationId: string;
    readonly tags: string[];
    readonly description: string;
    readonly requestBody: {
        readonly required: boolean;
        readonly content: object;
    };
    readonly responses: Record<string, {
        readonly description: string;
        readonly content: object;
    }>;
}
/** An OpenAPI 3.1 document of every operation, whose schemas are JSON Schema 2020-12. */
export declare function openApi(schema: Schema, info: OpenApiDocument['info']): OpenApiDocument;
