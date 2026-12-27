/**
 * What the posts modality registers with the substrate (ADR-24 §1, Accepted 2026-10-22).
 * Importing this module registers its kinds and roles with `@cosys/record`.
 *
 * **Three kinds.** A post, a reaction to a row of this modality, and a reshare of one. A
 * retraction is the substrate's tombstone and an edit is a supersede, as for every row.
 *
 * **None travels under an ordinary grant.** A daughter with a full view of her mother's record
 * does not receive every post her mother writes to the clinic's group: a post goes to the
 * audience it names, by `audienceRoute` (`audience.ts`), and to nobody else. That is the
 * `TRAVELS` answer this modality registers, and it is the same answer the clinic's replies give
 * for the same reason (a row with a route of its own). None is a control kind: a post is a
 * record of what someone wrote, and a revocation or an erasure reaches it like any other.
 *
 * **Four roles** beside the substrate's core (ADR-23 §2 as amended 2026-10-21, founder call 2):
 * who wrote it, who it is for, what it answers and who it names. A reaction and a reshare name
 * the row they are about with the core's `subject`.
 *
 * *Added 2026-10-22 (founder, ADR-24 §7):* **a vote** (up or down, on a row of this modality;
 * totals shown, nothing ordered by them), **a view** (that someone opened a post, written only
 * when the post asks for it), and a fifth role, **`collaborator`**: someone the author named who
 * may write new versions of the post.
 *
 * @module
 */
import { registerKinds, type KindSpec } from '@cosys/record/kinds';
import { registerRefRoles } from '@cosys/record/refs';

// Its payloads' versions travel with its kinds (PLAN M30-5).
import './versions.ts';

/** The modality's name, under which its kinds and roles are registered. */
export const POSTS = 'posts';

/** The kinds of this modality: a post, a reaction, a reshare, a vote and a view. */
export const POST_KINDS = [
  'public:post',
  'public:reaction',
  'public:reshare',
  'public:vote',
  'public:view',
  /**
   * A post's words as a signed Nostr event, for the operator's Nostr bridge and nobody else
   * (founder, 2026-10-24; ADR-22 §5 as amended): the one row of this modality whose audience is
   * a bridge. Its subject is the post; the event is a text note, or a deletion request for one.
   * *2026-10-30:* written by the public posts app (ADR-25) and by no health app, which
   * `check-share-gate.mjs` rule 6 holds; the kind stays here because the modality defines it.
   */
  'public:outward',
  /**
   * The Nostr accounts whose public notes come in, by key and nothing else (founder,
   * 2026-10-24): addressed to the Nostr bridge alone, a newer list superseding the older.
   * *2026-10-30:* in TApp, the accounts the patient added by hand and no others (ADR-22 call 6).
   */
  'public:follows',
  /**
   * A profile: the display name and the picture a person chose, and no other field (ADR-25 §3,
   * Accepted 2026-10-30; PLAN M23). Pseudonymous by construction: there is no field for a legal
   * name. A newer one supersedes the older. Defined here for the public posts app; no health app
   * writes one.
   */
  'public:profile',
] as const;

/** One of this modality's kinds. */
export type PostKind = (typeof POST_KINDS)[number];

/** The roles this modality registers beside the substrate's core ones. */
export const POST_REF_ROLES = [
  'author',
  'audience',
  'reply_to',
  'mention',
  'collaborator',
  /**
   * The bridge a post was also sent outside the circle through (founder, 2026-10-24): named on
   * the post, so everyone the post reaches sees that it left the circle too. *2026-10-30:* no
   * health app writes it; a row that carries one from before is read as an ordinary post.
   */
  'beyond',
] as const;

/** One of the roles this modality registers. */
export type PostRefRole = (typeof POST_REF_ROLES)[number];

const SPECS: { readonly [K in PostKind]: KindSpec } = {
  'public:post': { travels: false },
  'public:reaction': { travels: false },
  'public:reshare': { travels: false },
  'public:vote': { travels: false },
  'public:view': { travels: false },
  'public:outward': { travels: false },
  'public:follows': { travels: false },
  'public:profile': { travels: false },
};

registerKinds(POSTS, SPECS);

/**
 * **A cohort's key, handed to one member** (ADR-24 §2 as amended 2026-11-11, founder; `cohort-key.ts`).
 * Not a post, so not in `POST_KINDS`: it has a route of its own (`audienceRoute`, to the member it
 * names and only from an account that holds the cohort), never a grant's.
 */
export const COHORT_KEY_KIND = 'cohort:key';
registerKinds(POSTS, { [COHORT_KEY_KIND]: { travels: false } });
registerRefRoles(POSTS, POST_REF_ROLES);

/** Whether `kind` is one of this modality's kinds. */
export function isPostKind(kind: string): kind is PostKind {
  return (POST_KINDS as readonly string[]).includes(kind);
}

/**
 * The `public:` class: rows written to be read by an audience. Only this modality registers a
 * kind in it (`check-share-gate.mjs` rule 5), and only this class may ever have an outward
 * `TRAVELS` answer of yes (ADR-22 §5, which stays closed until the founder opens it).
 */
export function isPublicKind(kind: string): boolean {
  return kind.startsWith('public:');
}
