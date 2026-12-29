import { describe, expect, it } from 'vitest';
import { bytesToHex } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import { irohDeskSeed, irohTransportSeed } from '../src/iroh.ts';
import {
  nepDeskAuthor,
  nepDeskSeed,
  nepPhoneAuthor,
  nepPhoneSeed,
  nepShareTopic,
} from '../src/nep-keys.ts';

describe("a desk's lasting nep key (ADR-35 §4, call D1; PLAN M61-5a)", () => {
  const seed = new Uint8Array(32).fill(7);
  const deskA = identityFromSeed('clinic-device-A', seed);
  const deskB = identityFromSeed('clinic-device-B', seed);

  it('is the same on every start of one desk, so its rows keep one author', () => {
    const again = identityFromSeed('clinic-device-A', seed);
    expect(bytesToHex(nepDeskSeed(again))).toBe(bytesToHex(nepDeskSeed(deskA)));
    expect(nepDeskAuthor(again)).toBe(nepDeskAuthor(deskA));
  });

  it("is each desk's own, though every desk holds the clinic key", () => {
    expect(nepDeskAuthor(deskA)).not.toBe(nepDeskAuthor(deskB));
  });

  it("is none of the desk's iroh keys, each label naming its own key", () => {
    const nep = bytesToHex(nepDeskSeed(deskA));
    expect(nep).not.toBe(bytesToHex(irohDeskSeed(deskA)));
    expect(nep).not.toBe(bytesToHex(irohTransportSeed(deskA)));
  });

  it("is another clinic's another key", () => {
    const other = identityFromSeed('clinic-device-A', new Uint8Array(32).fill(8));
    expect(nepDeskAuthor(other)).not.toBe(nepDeskAuthor(deskA));
  });

  it('is an Ed25519 public key in lowercase hex', () => {
    expect(nepDeskAuthor(deskA)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("a phone's nep key (ADR-15 §10 as amended 2026-12-18; PLAN M61-9)", () => {
  const seed = new Uint8Array(32).fill(9);
  const phone = identityFromSeed('phone-device-A', seed);

  it('is the same on every start, and is neither her iroh key nor a desk key from the same seed', () => {
    expect(nepPhoneAuthor(identityFromSeed('phone-device-A', seed))).toBe(nepPhoneAuthor(phone));
    const nep = bytesToHex(nepPhoneSeed(phone));
    expect(nep).not.toBe(bytesToHex(irohTransportSeed(phone)));
    expect(nep).not.toBe(bytesToHex(nepDeskSeed(phone)));
  });

  it('is each device of hers its own, and an Ed25519 public key in lowercase hex', () => {
    expect(nepPhoneAuthor(identityFromSeed('phone-device-B', seed))).not.toBe(
      nepPhoneAuthor(phone),
    );
    expect(nepPhoneAuthor(phone)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('the record topic one share travels on (ADR-37 §12 T2; PLAN M61-10)', () => {
  const her = identityFromSeed('patients-phone', new Uint8Array(32).fill(11));
  const him = identityFromSeed('sons-phone', new Uint8Array(32).fill(12));
  const other = identityFromSeed('clinic-desk', new Uint8Array(32).fill(13));
  const key = (identity: typeof her) => bytesToHex(identity.publicKey);
  const GRANT = '01KCNB3J6X2V7Q9M4R8T5W1Y0Z';

  it('is the same id on both phones, each from its own secret and the other public key', () => {
    const hers = nepShareTopic(her, key(him), GRANT);
    expect(hers).toMatch(/^[0-9a-f]{64}$/);
    expect(nepShareTopic(him, key(her), GRANT)).toBe(hers);
  });

  it('is a new topic for a new grant, and another for another person', () => {
    const hers = nepShareTopic(her, key(him), GRANT);
    expect(nepShareTopic(her, key(him), '01KCNB3J6X2V7Q9M4R8T5W1Y1A')).not.toBe(hers);
    expect(nepShareTopic(her, key(other), GRANT)).not.toBe(hers);
  });

  it('cannot be named from public keys alone: a third party derives another id', () => {
    const hers = nepShareTopic(her, key(him), GRANT);
    expect(nepShareTopic(other, key(him), GRANT)).not.toBe(hers);
    expect(nepShareTopic(other, key(her), GRANT)).not.toBe(hers);
  });

  it('refuses a key that is not one, and a grant with no id', () => {
    expect(() => nepShareTopic(her, 'not hex', GRANT)).toThrow();
    expect(() => nepShareTopic(her, key(him), '')).toThrow();
  });
});
