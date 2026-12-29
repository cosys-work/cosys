import { describe, expect, it } from 'vitest';

import { makeEntries } from './fixtures.ts';
import { createSha256Stream, FULL_VIEW, ulid } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import type { AttachmentBody } from '../src/messages.ts';
import { admitAny, runSession } from '../src/session.ts';
import { createMemoryStore, type PeerStore } from '../src/store.ts';
import type { PeerStream } from '../src/transport.ts';

/**
 * **Stream, never buffer** (ADR-03 rule 7 on every path; PLAN M26-3). A 20 MB photograph crosses
 * a session and the receiving side never holds more than 4 MB of it at once.
 *
 * What is measured is the receiver's own buffering, exactly: the bytes the transport has handed
 * the receiving session, less the bytes its store has taken. Everything in between is the
 * session's. The transport here has real backpressure (a send waits until the other side read
 * it), as iroh's QUIC streams do, so the sender cannot run ahead and fill memory either; the
 * loopback network's unbounded queues would measure the queue, not the session. The bytes are
 * made as they are read and hashed as they are taken, so the test holds no copy of the file.
 */
const MB = 1024 * 1024;
const FILE_BYTES = 20 * MB;
const CEILING = 4 * MB;

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));

/** The file, made a slice at a time from a counter, the same every time it is read. */
async function* photograph(): AsyncIterable<Uint8Array> {
  const slice = 256 * 1024;
  for (let at = 0; at < FILE_BYTES; at += slice) {
    const bytes = new Uint8Array(Math.min(slice, FILE_BYTES - at));
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = ((at + i) * 2654435761) >>> 24;
    yield bytes;
  }
}

async function digestOfPhotograph(): Promise<string> {
  const hash = createSha256Stream();
  for await (const chunk of photograph()) hash.update(chunk);
  return hash.hex();
}

/** Two ends of a stream with one frame of room in each direction. */
function boundedPair(): [PeerStream, PeerStream, { delivered: number }] {
  const counted = { delivered: 0 };
  const lane = (count: boolean) => {
    let held: Uint8Array | null = null;
    let ended = false;
    let wakeReader: (() => void) | null = null;
    let wakeWriter: (() => void) | null = null;
    return {
      async send(bytes: Uint8Array) {
        while (held !== null) await new Promise<void>((resolve) => (wakeWriter = resolve));
        held = bytes;
        wakeReader?.();
        wakeReader = null;
      },
      end() {
        ended = true;
        wakeReader?.();
        wakeReader = null;
      },
      async *read() {
        for (;;) {
          if (held !== null) {
            const bytes: Uint8Array = held;
            held = null;
            wakeWriter?.();
            wakeWriter = null;
            if (count) counted.delivered += bytes.length;
            yield bytes;
            continue;
          }
          if (ended) return;
          await new Promise<void>((resolve) => (wakeReader = resolve));
        }
      },
    };
  };
  const toDaughter = lane(true);
  const toPatient = lane(false);
  const end = (remoteKey: Uint8Array, out: ReturnType<typeof lane>, inbound: ReturnType<typeof lane>): PeerStream => ({
    remoteKey,
    path: () => 'direct',
    send: (bytes) => out.send(bytes),
    finish: async () => out.end(),
    receive: () => inbound.read(),
    close: async () => {
      out.end();
      inbound.end();
    },
  });
  return [end(daughter.publicKey, toDaughter, toPatient), end(patient.publicKey, toPatient, toDaughter), counted];
}

describe('a 20 MB file over a direct session (PLAN M26-3)', () => {
  it('arrives whole, and the receiver never holds 4 MB of it', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 1 });
    const meta: AttachmentBody = {
      id: ulid(Date.UTC(2026, 9, 30, 6)),
      entryId: rows[0]!.id,
      mime: 'image/jpeg',
      sha256: await digestOfPhotograph(),
      byteSize: FILE_BYTES,
      createdAt: rows[0]!.recordedAt,
    };
    const sender: PeerStore = {
      ...createMemoryStore(rows),
      attachmentsFor: async (ids) => (ids.includes(meta.entryId) ? [meta] : []),
      hasAttachment: async (digest) => digest === meta.sha256,
      readAttachment: () => photograph(),
    };

    const [toDaughter, toPatient, counted] = boundedPair();
    let taken = 0;
    let widest = 0;
    let kept: string | null = null;
    const receiver: PeerStore = {
      ...createMemoryStore(),
      async putAttachment(item, chunks) {
        const hash = createSha256Stream();
        for await (const chunk of chunks) {
          // Measured as each chunk reaches the store: what the session holds besides it.
          widest = Math.max(widest, counted.delivered - taken);
          hash.update(chunk);
          taken += chunk.length;
        }
        const digest = hash.hex();
        if (digest !== item.sha256 || taken !== item.byteSize) return false;
        kept = digest;
        return true;
      },
    };

    const [sent, received] = await Promise.all([
      runSession(toDaughter, { identity: patient, store: sender, view: FULL_VIEW, authors: true, admit: admitAny, isInitiator: true }),
      runSession(toPatient, { identity: daughter, store: receiver, view: FULL_VIEW, authors: true, admit: admitAny, isInitiator: false }),
    ]);

    expect(sent.status).toBe('complete');
    expect(received.received.attachments).toBe(1);
    expect(kept).toBe(meta.sha256);
    expect(counted.delivered).toBeGreaterThan(FILE_BYTES);
    expect(widest).toBeLessThan(CEILING);
  }, 120_000);
});

