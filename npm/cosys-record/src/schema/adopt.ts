/**
 * An adoption: a person takes a release for her own devices (ADR-21 §7 as amended 2026-11-24, call
 * N4; PLAN M62-3). The row is a control kind, `adopt`, on her own log, and the MACER concept of the
 * same name (`spec/Macer/Kernel/Adopt.lean`) field for field: the release as the digest of what it
 * runs, its product, and its version as the publisher wrote it.
 *
 * **Which release her devices run is the latest adoption's** (`latestAdoption`, `mayInstall`): of
 * the `adopt` rows for a product, the one latest on her log names the release, and a release no
 * adoption names runs on none of them. A plugin's listing is a release: its product is the
 * manifest's id and its release the module's sha256 (`@tapp/peer-data`'s catalogue).
 *
 * Only the install holding her account key writes one; a linked install asks for it (ADR-34 §4 Q1,
 * PLAN M54-5), and none ever arrives from another person, whose adoption counts for nothing here.
 *
 * @module
 */

import { z } from 'zod';

/** An adoption's payload. Bounds as the spec's `Adopt.rules`: a product of 1 to 100 characters, a version of 1 to 40. */
export const adoptPayloadSchema: z.ZodObject<{
  release: z.ZodString;
  product: z.ZodString;
  version: z.ZodString;
}> = z.strictObject({
  /** The sha256 of what the release runs, lowercase hex: a plugin's module. */
  release: z.string().regex(/^[0-9a-f]{64}$/),
  /** What the release is of: a plugin's manifest id. */
  product: z.string().min(1).max(100),
  /** Its version, as the publisher wrote it. */
  version: z.string().min(1).max(40),
});

export type AdoptPayload = z.infer<typeof adoptPayloadSchema>;
