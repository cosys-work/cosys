/**
 * Tools an agent can call to ask a log questions. Each has a name, a description, a JSON Schema for its
 * input and a function, which is what MCP servers and the model providers' APIs take.
 *
 * The developer says which concepts and fields an agent may see, and may tie it to one entity. The agent
 * has no way to widen either. Nothing here writes.
 *
 * @module
 */
import type { Readable } from '../kernel/log.js';
import { type Embedder } from './embeddings.js';
import type { Sql } from './sql.js';
/** One field that an agent may see, and what it is told of it. */
export interface FieldGuide {
    readonly type: 'number' | 'text' | 'boolean' | 'json';
    /** What it means, for the agent. */
    readonly about: string;
    readonly unit?: string;
    /**
     * For numbers that a record may hold a stretch of: the time between two of them in milliseconds, or the
     * path that says so. An agent is told how many there are, and asks for them as a series.
     */
    readonly step?: number | string;
}
/** One concept that an agent may see, and which of its fields. */
export interface ConceptGuide {
    readonly about: string;
    /** By path into the body, with `.` between keys. A field that is not here is never shown or searched. */
    readonly fields: Readonly<Record<string, FieldGuide>>;
}
/** What the tools may show. An agent cannot widen any of it. */
export interface ToolOptions {
    readonly log: Readable;
    /** What the agent may see, by concept key such as `reading@1`. */
    readonly concepts: Readonly<Record<string, ConceptGuide>>;
    /** Ties every answer to this one entity. There is no SQL tool then, since SQL reads all of them. */
    readonly entity?: string;
    /** Gives a tool that finds records by meaning. */
    readonly embedder?: Embedder;
    /** Gives a tool that takes SQL. It reads whatever `sql` has as tables, and only that. */
    readonly sql?: {
        readonly engine: Sql;
        readonly tables: string;
    };
    /** How far local time is ahead of UTC, in minutes, so that days begin at local midnight. */
    readonly utcOffset?: number;
    /** The most records or rows in one answer. 50 when absent. */
    readonly most?: number;
}
/** What a tool gives the agent. */
export interface ToolResult {
    readonly isError: boolean;
    /** JSON for the agent; for an error, a sentence that says what to change. */
    readonly text: string;
}
/** One tool, in the form that MCP servers and model providers take. */
export interface Tool {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Schema & {
        readonly type: 'object';
    };
    /** Checks the input and answers. It throws for a fault here, and never for what the agent sent. */
    call(input: unknown): Promise<ToolResult>;
}
/** The part of JSON Schema these tools use. */
interface Schema {
    readonly type: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
    readonly description?: string;
    readonly enum?: readonly string[];
    readonly pattern?: string;
    readonly minimum?: number;
    readonly maximum?: number;
    readonly items?: Schema;
    readonly properties?: Readonly<Record<string, Schema>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
}
/** Read-only tools over a log whose stamps are milliseconds since 1970. */
export declare function agentTools(o: ToolOptions): Tool[];
export {};
