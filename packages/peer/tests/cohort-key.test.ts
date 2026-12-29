import { describe, expect, it } from 'vitest';

import { openCohortKey, sealCohortKey, type SealedCohortKey } from '../src/cohort-key.ts';
import { bytesToHex, ed25519, randomBytes, toBase64, fromBase64 } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';

const person = (name: string) => identityFromSeed(name, randomBytes(32));
const hex = (bytes: Uint8Array) => bytesToHex(bytes);

describe('a cohort key handed to a member (ADR-24 §2, 2026-11-11)', () => {
  it('opens for the member it was sealed to, as the seed of the cohort it names', () => {
    const seed = randomBytes(32);
    const daughter = person('daughter');
    const handOver = sealCohortKey(seed, hex(daughter.publicKey));
    expect(handOver.cohort).toBe(hex(ed25519.getPublicKey(seed)));
    expect(handOver.member).toBe(hex(daughter.publicKey));
    const opened = openCohortKey(handOver, daughter);
    expect(opened === null ? null : hex(opened)).toBe(hex(seed));
  });

  it('carries the seed only sealed', () => {
    const seed = randomBytes(32);
    const handOver = sealCohortKey(seed, hex(person('daughter').publicKey));
    expect(JSON.stringify(handOver)).not.toContain(hex(seed));
    expect(JSON.stringify(handOver)).not.toContain(toBase64(seed));
  });

  it('does not open for anyone else, even with the member field rewritten to them', () => {
    const seed = randomBytes(32);
    const daughter = person('daughter');
    const stranger = person('stranger');
    const handOver = sealCohortKey(seed, hex(daughter.publicKey));
    expect(openCohortKey(handOver, stranger)).toBeNull();
    expect(openCohortKey({ ...handOver, member: hex(stranger.publicKey) }, stranger)).toBeNull();
  });

  it('does not open when it names another cohort, or when anything sealed was changed', () => {
    const seed = randomBytes(32);
    const daughter = person('daughter');
    const handOver = sealCohortKey(seed, hex(daughter.publicKey));
    const other = hex(ed25519.getPublicKey(randomBytes(32)));
    const sealed = fromBase64(handOver.sealed);
    sealed[0] = sealed[0]! ^ 1;
    const tampered: SealedCohortKey[] = [
      { ...handOver, cohort: other },
      { ...handOver, sealed: toBase64(sealed) },
      { ...handOver, nonce: hex(randomBytes(24)) },
      { ...handOver, ephemeral: hex(randomBytes(32)) },
      { ...handOver, ephemeral: 'not hex' },
      { ...handOver, v: 2 as 1 },
    ];
    for (const one of tampered) expect(openCohortKey(one, daughter)).toBeNull();
  });

  it('refuses a seed that is not the key of the cohort it names', () => {
    // Someone who does not hold the family's key can seal a seed of their own and name the
    // family: it opens, and the seed does not derive the family's key, so it is refused.
    const family = hex(ed25519.getPublicKey(randomBytes(32)));
    const daughter = person('daughter');
    const forged = { ...sealCohortKey(randomBytes(32), hex(daughter.publicKey)), cohort: family };
    expect(openCohortKey(forged, daughter)).toBeNull();
  });

  it('refuses to seal anything but a 32-byte seed to a 32-byte key', () => {
    expect(() => sealCohortKey(randomBytes(31), hex(person('d').publicKey))).toThrow();
    expect(() => sealCohortKey(randomBytes(32), 'nope')).toThrow();
  });
});
