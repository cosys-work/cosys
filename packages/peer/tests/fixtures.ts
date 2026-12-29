import { bytesToHex, sha256, ulid } from '../src/deps.ts';
import type { AttachmentBody, SyncEntry } from '@cosys/peer';

/**
 * The corpus ADR-14 §Decision's test streams: "1 000 fixture entries and 20 attachments
 * (~30 MB)".
 *
 * Shared between the loopback suite and the on-device harness so that the numbers the two
 * produce are about the transport and not about two different piles of data. Entries are
 * generated against a fixed clock and a seeded pseudo-random source: a second run produces
 * the same ULIDs, so "resume from where it stopped" is a reproducible test rather than an
 * anecdote.
 *
 * Nothing here is clinical. The readings are a sine wave around a plausible fasting value and
 * mean nothing; the attachments are noise the size of a phone photograph. A fixture that
 * looked like a real patient would eventually be shown to one.
 */

/** A small deterministic PRNG. Not cryptography — `randomBytes` is, and this is not it. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

export interface FixtureOptions {
  readonly deviceId: string;
  readonly count?: number;
  /** Fixed start, so ULIDs — and therefore cursors — repeat exactly across runs. */
  readonly startedAt?: number;
  readonly seed?: number;
}

export function makeEntries(options: FixtureOptions): SyncEntry[] {
  const count = options.count ?? 1000;
  const startedAt = options.startedAt ?? Date.UTC(2026, 5, 1, 6, 0, 0);
  const random = seeded(options.seed ?? 1);
  const rows: SyncEntry[] = [];

  for (let index = 0; index < count; index += 1) {
    // Six readings a day, as someone on a meter takes.
    const at = startedAt + index * 4 * 60 * 60 * 1000;
    const occurredAt = new Date(at).toISOString();
    const value = Math.round(120 + 45 * Math.sin(index / 7) + random() * 20);
    rows.push({
      id: ulid(at),
      kind: 'glucose',
      occurredAt,
      recordedAt: occurredAt,
      deviceId: options.deviceId,
      source: 'manual',
      supersedesId: null,
      targetId: null,
      payload: JSON.stringify({ valueMgdl: value, context: 'fasting' }),
      glucoseMgdl: value,
      aiModelId: null,
      aiSuggestion: null,
    });
  }
  return rows;
}

export interface FixtureAttachment {
  readonly meta: AttachmentBody;
  readonly bytes: Uint8Array;
}

/** Twenty files of ~1.5 MB: the ADR's ~30 MB, in the shape a scanned report arrives in. */
export function makeAttachments(
  entries: readonly SyncEntry[],
  options: { readonly count?: number; readonly bytesEach?: number; readonly seed?: number } = {},
): FixtureAttachment[] {
  const count = options.count ?? 20;
  const bytesEach = options.bytesEach ?? 1_500_000;
  const random = seeded(options.seed ?? 7);
  const out: FixtureAttachment[] = [];

  for (let index = 0; index < count && index < entries.length; index += 1) {
    const bytes = new Uint8Array(bytesEach);
    for (let offset = 0; offset < bytes.length; offset += 1) bytes[offset] = (random() * 256) | 0;
    const entry = entries[index * Math.floor(entries.length / count)] ?? entries[index]!;
    out.push({
      bytes,
      meta: {
        id: ulid(Date.UTC(2026, 5, 1, 7, index)),
        entryId: entry.id,
        mime: 'image/jpeg',
        sha256: bytesToHex(sha256(bytes)),
        byteSize: bytes.length,
        createdAt: entry.recordedAt,
      },
    });
  }
  return out;
}
