/**
 * What a plugin is, before any of it runs (ADR-21 §7 as lifted 2026-10-24; PLAN M22-1, M22-2).
 *
 * A plugin is a WebAssembly module and this manifest: the module's SHA-256 and size, the host
 * functions it may import, the projections it may read, and the vocabulary its views are written
 * in. **The manifest is the whole of what a module may reach.** The host builds the import object
 * from `grants` and nothing else, answers `read` for the names in `reads` that the patient also
 * chose and for no other, and refuses a module whose own import list asks for anything more.
 *
 * Where a manifest comes from decides whether it is trusted. A **core** plugin's is pinned in this
 * package's source and ships in the app (`core.ts`), so the release is its signature (founder,
 * 2026-10-24). A marketplace plugin's arrives in a listing the catalogue's operator signs (ADR-21 §4, M22-1).
 *
 * @module
 */
import { z } from 'zod';
/** The ABI this host speaks: JSON over linear memory, one event per call (`host.ts`). */
export declare const ABI_VERSION = 1;
/** The one module name a plugin may import from. */
export declare const HOST_MODULE = "cosys";
/**
 * The host functions, by the grant that admits them. Each is a share or a suggestion the patient
 * can see (ADR-21 §7): `read` a projection the patient chose, `describe` a view the app draws with
 * its own components, `suggest` a row the patient confirms in a form, and `render` the one file
 * the patient opened, of a format the manifest declares, into a description the app draws (M22-6).
 * There is no clock, no randomness, no network and no WASI.
 */
export declare const GRANTS: {
    readonly read: readonly ["read", "read_into"];
    readonly describe: readonly ["describe"];
    readonly suggest: readonly ["suggest"];
    readonly render: readonly ["file", "file_into", "render"];
};
/** A grant a manifest may hold. */
export type Grant = keyof typeof GRANTS;
/**
 * What a module must export for the host to call it. There is no `free`: an instance lives for one
 * event and is thrown away whole (`host.ts`).
 */
export declare const REQUIRED_EXPORTS: {
    readonly memory: "memory";
    readonly cosys_alloc: "function";
    readonly cosys_handle: "function";
};
/**
 * **Projections are share levels** (founder, 2026-10-24, ADR-21 §7 call 4): a plugin never reads
 * anything the patient has not chosen to give it, and what it may be given is one of these, never
 * the record.
 *
 * - `posts`: the shape of the posts this account holds, as `@cosys/posts` rows: each post's id,
 *   author key, time and the row it answers; each reshare's and reaction's author and subject; a
 *   reaction's mark. **No words, no files and nothing of the health record.**
 * - `joints` (PLAN M49-2): the patient's own joint symptoms, as shape: each one's id, time, joint
 *   and side (`joints.ts`). **Never her rating, the stiffness, the swelling or a word she wrote**;
 *   a comorbidity plugin in a health app is the only kind that asks for it.
 */
export declare const PROJECTIONS: readonly ["posts", "joints"];
/** A projection a manifest may read. */
export type ProjectionName = (typeof PROJECTIONS)[number];
/**
 * The file formats a renderer may declare (ADR-24 §7): the formats a post may carry that the app
 * has no renderer of its own for. A renderer is handed a file only of a format it declares.
 */
export declare const RENDER_FORMATS: readonly ["audio/mpeg", "audio/mp4", "audio/ogg", "video/mp4", "video/webm", "application/pdf"];
/** A file format a renderer may declare. */
export type RenderFormat = (typeof RENDER_FORMATS)[number];
/** The view vocabularies the app can draw (`conversations.ts` is the first, `joints.ts` the second). */
export declare const VOCABULARIES: readonly ["conversations", "joints"];
/** A view vocabulary a manifest may name. */
export type Vocabulary = (typeof VOCABULARIES)[number];
/** The largest module the host compiles. */
export declare const MODULE_MAX: number;
/** A plugin's manifest: what the module is and the whole of what it may reach. */
export interface PluginManifest {
    /** Lowercase, stable across versions: what a patient's choice to turn it on is stored under. */
    id: string;
    version: string;
    abi: typeof ABI_VERSION;
    /** `core` for a plugin built into the app; a listed provider's key otherwise (M22-1). */
    provider: string;
    module: {
        sha256: string;
        bytes: number;
    };
    grants: Grant[];
    reads: ProjectionName[];
    views: Vocabulary[];
    /** The formats it renders: what `render` is for, and the only files it is ever handed. */
    formats: RenderFormat[];
}
/** A manifest as the host accepts it: strict, and each grant matched by what it is for. */
export declare const manifestSchema: z.ZodType<PluginManifest>;
/** The host function names a manifest admits. */
export declare function grantedImports(manifest: PluginManifest): ReadonlySet<string>;
