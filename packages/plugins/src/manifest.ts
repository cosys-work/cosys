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
export const ABI_VERSION = 1;

/** The one module name a plugin may import from. */
export const HOST_MODULE = 'cosys';

/**
 * The host functions, by the grant that admits them. Each is a share or a suggestion the patient
 * can see (ADR-21 §7): `read` a projection the patient chose, `describe` a view the app draws with
 * its own components, `suggest` a row the patient confirms in a form, and `render` the one file
 * the patient opened, of a format the manifest declares, into a description the app draws (M22-6).
 * There is no clock, no randomness, no network and no WASI.
 */
export const GRANTS = {
  read: ['read', 'read_into'],
  describe: ['describe'],
  suggest: ['suggest'],
  render: ['file', 'file_into', 'render'],
} as const;

/** A grant a manifest may hold. */
export type Grant = keyof typeof GRANTS;

/**
 * What a module must export for the host to call it. There is no `free`: an instance lives for one
 * event and is thrown away whole (`host.ts`).
 */
export const REQUIRED_EXPORTS = {
  memory: 'memory',
  cosys_alloc: 'function',
  cosys_handle: 'function',
} as const;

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
export const PROJECTIONS = ['posts', 'joints'] as const;
/** A projection a manifest may read. */
export type ProjectionName = (typeof PROJECTIONS)[number];

/**
 * The file formats a renderer may declare (ADR-24 §7): the formats a post may carry that the app
 * has no renderer of its own for. A renderer is handed a file only of a format it declares.
 */
export const RENDER_FORMATS = [
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'video/mp4',
  'video/webm',
  'application/pdf',
] as const;
/** A file format a renderer may declare. */
export type RenderFormat = (typeof RENDER_FORMATS)[number];

/** The view vocabularies the app can draw (`conversations.ts` is the first, `joints.ts` the second). */
export const VOCABULARIES = ['conversations', 'joints'] as const;
/** A view vocabulary a manifest may name. */
export type Vocabulary = (typeof VOCABULARIES)[number];

/** The largest module the host compiles. */
export const MODULE_MAX = 4 * 1024 * 1024;

const SHA256 = /^[0-9a-f]{64}$/;

/** A plugin's manifest: what the module is and the whole of what it may reach. */
export interface PluginManifest {
  /** Lowercase, stable across versions: what a patient's choice to turn it on is stored under. */
  id: string;
  version: string;
  abi: typeof ABI_VERSION;
  /** `core` for a plugin built into the app; a listed provider's key otherwise (M22-1). */
  provider: string;
  module: { sha256: string; bytes: number };
  grants: Grant[];
  reads: ProjectionName[];
  views: Vocabulary[];
  /** The formats it renders: what `render` is for, and the only files it is ever handed. */
  formats: RenderFormat[];
}

/** A manifest as the host accepts it: strict, and each grant matched by what it is for. */
export const manifestSchema: z.ZodType<PluginManifest> = z
  .object({
    /** Lowercase, stable across versions: what a patient's choice to turn it on is stored under. */
    id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    abi: z.literal(ABI_VERSION),
    /** `core` for a plugin built into the app; a listed provider's key otherwise (M22-1). */
    provider: z.union([z.literal('core'), z.string().regex(SHA256)]),
    module: z
      .object({
        sha256: z.string().regex(SHA256),
        bytes: z.number().int().positive().max(MODULE_MAX),
      })
      .strict(),
    grants: z.array(z.enum(Object.keys(GRANTS) as [Grant, ...Grant[]])).min(1),
    reads: z.array(z.enum(PROJECTIONS)),
    views: z.array(z.enum(VOCABULARIES)),
    /** The formats it renders: what `render` is for, and the only files it is ever handed. */
    formats: z.array(z.enum(RENDER_FORMATS)),
  })
  .strict()
  .refine((m) => m.grants.includes('read') === m.reads.length > 0, {
    message: 'a plugin reads projections exactly when it is granted read',
  })
  .refine((m) => m.grants.includes('describe') === m.views.length > 0, {
    message: 'a plugin names a vocabulary exactly when it is granted describe',
  })
  .refine((m) => m.grants.includes('render') === m.formats.length > 0, {
    message: 'a plugin declares formats exactly when it is granted render',
  });


/** The host function names a manifest admits. */
export function grantedImports(manifest: PluginManifest): ReadonlySet<string> {
  return new Set(manifest.grants.flatMap((grant) => GRANTS[grant]));
}
