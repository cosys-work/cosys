/**
 * The core plugins: built into the app, pinned here (founder, 2026-10-24).
 *
 * A core plugin needs no listing. Its module ships in the app, its manifest is this source, and
 * the release is its signature, the reasoning `apps/tapp/src/data/peer/pilot.ts` gives for pinning
 * the pilot recipient: something that changes once a release costs a release to change. It still
 * runs in the same host, with the same checks, as a plugin from the marketplace will: the digest
 * here is checked against the bytes on every load, and the patient turns it on before it reads
 * anything.
 *
 * Each module is built from `packages/plugins/modules/<id>` by `scripts/build-plugins.mjs`, which
 * also checks, in `npm run verify`, that the source still builds the bytes pinned here.
 *
 * @module
 */
import { fromBase64 } from '@cosys/crypto/base64';

import * as conversationsModule from './generated/conversations.ts';
import * as mediaModule from './generated/media.ts';
import * as pdfModule from './generated/pdf.ts';
import type { PluginManifest } from './manifest.ts';

/** A plugin built into the app: its manifest, pinned here, and its module's bytes. */
export interface CorePlugin {
  readonly manifest: PluginManifest;
  /** The module's bytes, decoded when asked for: the page that runs it is the one that needs them. */
  module(): Uint8Array;
}

/**
 * **Conversations**: replies in threads, reposts and reactions, as Mastodon and X show them, over
 * the posts this account holds. Reads the `posts` projection, describes `conversations` views, and
 * suggests a reply, a repost, a quote, a reaction or taking a repost back.
 */
export const CONVERSATIONS: CorePlugin = {
  manifest: {
    id: 'conversations',
    version: '0.1.0',
    abi: 1,
    provider: 'core',
    module: { sha256: conversationsModule.MODULE_SHA256, bytes: conversationsModule.MODULE_BYTES },
    grants: ['read', 'describe', 'suggest'],
    reads: ['posts'],
    views: ['conversations'],
    formats: [],
  },
  module: () => fromBase64(conversationsModule.MODULE_BASE64.replace(/\s/g, '')),
};

/**
 * **Media**, the renderer for sound and video in posts (M22-6): reads the file's container and
 * says how long it is, in which codec and how large, for the app's own player. Handed only the
 * file the patient opened; reads nothing else.
 */
export const MEDIA: CorePlugin = {
  manifest: {
    id: 'media',
    version: '0.1.0',
    abi: 1,
    provider: 'core',
    module: { sha256: mediaModule.MODULE_SHA256, bytes: mediaModule.MODULE_BYTES },
    grants: ['render'],
    reads: [],
    views: [],
    formats: ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'video/mp4', 'video/webm'],
  },
  module: () => fromBase64(mediaModule.MODULE_BASE64.replace(/\s/g, '')),
};

/**
 * **PDF**, the renderer for documents in posts (M22-6): reads each page's text, which the app shows
 * beside the pages its own rasteriser draws. Handed only the file the patient opened.
 */
export const PDF: CorePlugin = {
  manifest: {
    id: 'pdf',
    version: '0.1.0',
    abi: 1,
    provider: 'core',
    module: { sha256: pdfModule.MODULE_SHA256, bytes: pdfModule.MODULE_BYTES },
    grants: ['render'],
    reads: [],
    views: [],
    formats: ['application/pdf'],
  },
  module: () => fromBase64(pdfModule.MODULE_BASE64.replace(/\s/g, '')),
};

/** Every core plugin, in the order the plugin screen lists them. */
export const CORE_PLUGINS: readonly CorePlugin[] = [CONVERSATIONS, MEDIA, PDF];

/** The core renderer for a format, if the build has one. */
export function coreRendererFor(mediaType: string): CorePlugin | null {
  return (
    CORE_PLUGINS.find((plugin) =>
      (plugin.manifest.formats as readonly string[]).includes(mediaType),
    ) ?? null
  );
}
