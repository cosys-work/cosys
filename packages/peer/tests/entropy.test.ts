import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { concatBytes, installGlobalRandom, randomBytes, x25519 } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import { addressOf, openFromMailbox, sealForMailbox } from '../src/mailbox.ts';
import { MESSAGE_TYPE, type Message } from '../src/messages.ts';

/**
 * Entropy comes from `expo-crypto`, never from `@noble`'s default (ADR-03).
 *
 * Found 2026-09-23 on the first real sync between two handsets: `x25519.keygen()` with no seed
 * reaches for `globalThis.crypto.getRandomValues`. Node has one, so every test in this package
 * passed; Hermes does not, so the Galaxy M16 threw inside `randomBytes` the first time it
 * sealed a deposit. The same shape sat in `src/lib/crypto/signing.ts`, one consent away from
 * the same crash.
 *
 * Two checks, because each misses what the other catches. The runtime one seals a frame with
 * the global removed, the way a phone runs it. The source one refuses the unseeded calls
 * themselves, so a new call site fails here rather than on a handset.
 */

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));

async function* one(message: Message): AsyncIterable<Message> {
  yield message;
}

async function* blob(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sealing where there is no global crypto, as on Hermes', () => {
  it('seals a frame the recipient can open once the app has installed its source', async () => {
    vi.stubGlobal('crypto', undefined);
    expect(globalThis.crypto).toBeUndefined();
    // What `src/lib/random.ts` does when it is first imported on a phone.
    installGlobalRandom();
    expect(typeof globalThis.crypto?.getRandomValues).toBe('function');

    const parts: Uint8Array[] = [];
    for await (const part of sealForMailbox(
      patient,
      addressOf(daughter),
      one({ type: MESSAGE_TYPE.done }),
      'no-global-crypto',
    )) {
      parts.push(part);
    }

    const delivery = await openFromMailbox(daughter, blob(concatBytes(parts)));
    expect(delivery.senderIdentityKey).toStrictEqual(patient.publicKey);
    const opened: Message[] = [];
    for await (const message of delivery.messages) opened.push(message);
    expect(opened.map((message) => message.type)).toEqual([MESSAGE_TYPE.done]);
  });

  it('proves the stub bites: without the installed source, @noble cannot even derive a key', () => {
    vi.stubGlobal('crypto', undefined);
    // Not only an unseeded `keygen()`: a seeded derivation still blinds its scalar multiply
    // with fresh randomness, which is why the source is installed rather than every call site
    // seeded. A fixed seed shows it is `@noble` that throws and not `randomBytes`. (Since
    // 2026-09-24 `x25519` is the `src/lib/crypto` facade in `deps.ts`, whose `keygen` cannot be
    // called without a seed, so the unseeded form no longer type-checks.)
    expect(() => x25519.keygen(new Uint8Array(32).fill(7))).toThrow(/getRandomValues/);
    expect(() => x25519.keygen(randomBytes(32))).toThrow(/getRandomValues/);
  });
});

describe('no call site leaves the randomness to @noble', () => {
  const roots = [
    fileURLToPath(new URL('../src', import.meta.url)),
    fileURLToPath(new URL('../../crypto/src', import.meta.url)),
  ];
  const unseeded = /\b(?:keygen|randomSecretKey|randomPrivateKey)\(\s*\)/;

  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
    });

  it('finds none', () => {
    const offenders = roots
      .flatMap(files)
      .filter((path) => unseeded.test(readFileSync(path, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
