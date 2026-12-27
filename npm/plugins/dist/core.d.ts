import type { PluginManifest } from './manifest.js';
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
export declare const CONVERSATIONS: CorePlugin;
/**
 * **Media**, the renderer for sound and video in posts (M22-6): reads the file's container and
 * says how long it is, in which codec and how large, for the app's own player. Handed only the
 * file the patient opened; reads nothing else.
 */
export declare const MEDIA: CorePlugin;
/**
 * **PDF**, the renderer for documents in posts (M22-6): reads each page's text, which the app shows
 * beside the pages its own rasteriser draws. Handed only the file the patient opened.
 */
export declare const PDF: CorePlugin;
/** Every core plugin, in the order the plugin screen lists them. */
export declare const CORE_PLUGINS: readonly CorePlugin[];
/** The core renderer for a format, if the build has one. */
export declare function coreRendererFor(mediaType: string): CorePlugin | null;
