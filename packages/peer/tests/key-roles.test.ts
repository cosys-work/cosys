import { describe, expect, it } from 'vitest';

import { createProvisioningClient, type IdentityKey, type PilotKey } from '../src/couch/provisioning.ts';
import { asKey } from '../src/deps.ts';
import { identityFromSeed, type DeviceIdentity } from '../src/identity.ts';
import { mailboxKey } from '../src/mailbox.ts';

/**
 * **A key of one role is never passed where another is expected** (the design page's §3.4, PLAN
 * M30-4 (b)). The `@ts-expect-error` lines are the test: each is a mistake the type checker now
 * refuses, and if one ever compiled, `tsc` would fail on the unused directive.
 */
const identity = identityFromSeed('device', new Uint8Array(32).fill(5));
const telemetry: PilotKey = {
  publicKey: asKey('telemetry', identity.publicKey),
  secretKey: asKey('telemetry', identity.secretKey),
};
const client = createProvisioningClient({ server: 'http://127.0.0.1:1' });

describe('key roles', () => {
  it('keep the telemetry key and the peer identity apart (ADR-12 §M1)', () => {
    const consent = (key: PilotKey) => client.pilotConsent(key);
    const asItself = (key: IdentityKey) => client.registerPushToken(key, null);
    // @ts-expect-error the device identity is not the pilot's telemetry key
    void (() => consent(identity));
    // @ts-expect-error nor is the telemetry key the device identity
    void (() => asItself(telemetry));
    // @ts-expect-error and no identity is built from it
    const pretending: DeviceIdentity['secretKey'] = telemetry.secretKey;
    void pretending;
    expect(typeof consent).toBe('function');
  });

  it('keep the mailbox key out of the identity it is derived from', () => {
    const mailbox = mailboxKey(identity);
    // @ts-expect-error a mailbox secret is not an identity seed
    const wrong: DeviceIdentity['secretKey'] = mailbox.secretKey;
    void wrong;
    // Plain bytes not yet branded still fit, so tests and old callers need not change at once.
    const plain: DeviceIdentity = {
      deviceId: 'x',
      publicKey: new Uint8Array(32),
      secretKey: new Uint8Array(32),
    };
    expect(plain.secretKey).toHaveLength(32);
  });
});
