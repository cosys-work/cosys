import { type PluginManifest } from './manifest.js';
/** The most bytes one view or suggestion may be. */
export declare const OUTPUT_MAX: number;
/** The most bytes one rendering may be: a document's text is longer than a view. */
export declare const RENDER_MAX: number;
/** The largest file a renderer is handed. */
export declare const FILE_MAX: number;
/** The most linear memory a call may end with, unless the caller sets less. */
export declare const MEMORY_MAX: number;
/** Why a module was refused before it ran. */
export type RefusalReason = 'manifest' | 'digest' | 'invalid' | 'import' | 'export';
/** A module that will not be run, and why. Nothing of it was instantiated. */
export declare class PluginRefused extends Error {
    readonly reason: RefusalReason;
    readonly detail: string;
    constructor(reason: RefusalReason, detail: string);
}
/** What one event produced; each is `null` when the call faulted or said nothing. */
export interface PluginOutput {
    readonly view: unknown;
    readonly suggestion: unknown;
    /** What a renderer made of the file it was handed (`render`, M22-6). */
    readonly rendered: unknown;
}
/** The one file a renderer is handed with an event: the file the patient opened. */
export interface RenderFile {
    /** Its format, decided by its bytes (`@cosys/posts/formats`), never by its name. */
    readonly mediaType: string;
    readonly bytes: Uint8Array;
}
/** A module that passed every check, compiled and ready to call. */
export interface LoadedPlugin {
    readonly manifest: PluginManifest;
    /**
     * Runs one event. `projections` holds what the patient chose to give this plugin, by name; a
     * name the manifest does not list is not offered even when present. `file` is offered through
     * `file` only to a renderer, and only when its format is one the manifest declares.
     */
    call(event: unknown, projections: Readonly<Partial<Record<string, unknown>>>, file?: RenderFile): PluginOutput;
}
/** How a module is loaded: the bounds the host holds it to. */
export interface LoadOptions {
    /** Less than `MEMORY_MAX`, for a page that has less to spare. */
    readonly memoryMax?: number;
}
/** Checks `bytes` against `manifest`, compiles it, and returns a plugin to call; or refuses. */
export declare function loadPlugin(bytes: Uint8Array, manifest: PluginManifest, options?: LoadOptions): Promise<LoadedPlugin>;
