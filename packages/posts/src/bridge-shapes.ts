import { registerImportShapes } from '@cosys/record/bridge';
import { z } from 'zod';

import { POSTS } from './kinds.ts';
import { POST_TEXT_MAX } from './schema.ts';

/**
 * **A public note from outside the circle**, as the Nostr bridge brings it in (founder,
 * 2026-10-24; ADR-22 §5 as amended): the `bridge:import` shape the posts modality registers. It is
 * a note from a Nostr account in the person's trust network, or one they added by hand, and it
 * shows in the circle feed marked as from outside the circle.
 *
 * The author is a Nostr key and never one of ours; the phone names it from the records of the
 * people it is paired with, or as an account the patient added. The words are as the note had them;
 * the bridge checked its signature before writing this, and the row's origin is `nostr:<event id>`.
 *
 * @module
 */
/** The import shape name of a public Nostr text note. */
export const NOSTR_NOTE_SHAPE = 'nostr_note';

/** A `nostr_note` import's body (author, words, time), strict. */
export const nostrNoteImportSchema: z.ZodObject<
  { author: z.ZodString; text: z.ZodString; at: z.ZodISODateTime },
  z.core.$strict
> = z.strictObject({
  /** The note's author, a Nostr key, x-only lowercase hex. */
  author: z.string().regex(/^[0-9a-f]{64}$/),
  /** The words. */
  text: z.string().min(1).max(POST_TEXT_MAX),
  /** When its author says it was written, ISO 8601. */
  at: z.iso.datetime({ offset: true }),
});

/** A note's body, as parsed. */
export type NostrNoteImport = z.infer<typeof nostrNoteImportSchema>;

registerImportShapes(POSTS, { [NOSTR_NOTE_SHAPE]: nostrNoteImportSchema });
