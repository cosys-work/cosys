import './versions.js';
/** The modality's name, under which its kinds and roles are registered. */
export declare const POSTS = "posts";
/** The kinds of this modality: a post, a reaction, a reshare, a vote and a view. */
export declare const POST_KINDS: readonly ["public:post", "public:reaction", "public:reshare", "public:vote", "public:view", "public:outward", "public:follows", "public:profile"];
/** One of this modality's kinds. */
export type PostKind = (typeof POST_KINDS)[number];
/** The roles this modality registers beside the substrate's core ones. */
export declare const POST_REF_ROLES: readonly ["author", "audience", "reply_to", "mention", "collaborator", "beyond"];
/** One of the roles this modality registers. */
export type PostRefRole = (typeof POST_REF_ROLES)[number];
/**
 * **A cohort's key, handed to one member** (ADR-24 §2 as amended 2026-11-11, founder; `cohort-key.ts`).
 * Not a post, so not in `POST_KINDS`: it has a route of its own (`audienceRoute`, to the member it
 * names and only from an account that holds the cohort), never a grant's.
 */
export declare const COHORT_KEY_KIND = "cohort:key";
/** Whether `kind` is one of this modality's kinds. */
export declare function isPostKind(kind: string): kind is PostKind;
/**
 * The `public:` class: rows written to be read by an audience. Only this modality registers a
 * kind in it (`check-share-gate.mjs` rule 5), and only this class may ever have an outward
 * `TRAVELS` answer of yes (ADR-22 §5, which stays closed until the founder opens it).
 */
export declare function isPublicKind(kind: string): boolean;
