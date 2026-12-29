import { describe, expect, it } from 'vitest';

import clinicVectors from '../src/clinic-directory-vectors.json';
import {
  clinicEntryProblem,
  decodeClinicInvite,
  encodeClinicInvite,
  type SignedClinicEntry,
} from '../src/clinic.ts';
import { bytesToHex, ed25519 } from '../src/deps.ts';
import {
  OPERATOR_KINDS,
  operatorEntryBytes,
  operatorEntryProblem,
  operatorRevokedBytes,
  operatorRevokedProblem,
  siteEntriesOf,
  verifiedOperators,
  verifiedOperatorsAsOf,
  type OperatorEntry,
  type SignedOperatorEntry,
  type SignedOperatorRevoked,
  operatorRelayUrls,
} from '../src/operator-directory.ts';
import vectors from '../src/operator-directory-vectors.json';

/**
 * Operator entries, checked offline on the phone (ADR-38 §3 and §4; PLAN M58-2): the vectors the
 * Node signer and the Rust relay pass too, then the scenarios — verified, expired, revoked, a kind
 * call O6 does not allow, and a signer the app does not pin.
 */

const NOW = Date.parse(vectors.now);
const trusted = vectors.trusted;
type Case = {
  note: string;
  signed: SignedOperatorEntry;
  revocations?: SignedOperatorRevoked[];
  now?: string;
  problem: string | null;
};
const cases = vectors.cases as unknown as Case[];
const revoked = vectors.revoked.signed as unknown as SignedOperatorRevoked;
const byNote = (note: string) => cases.find((c) => c.note === note)!;

describe('an operator entry', () => {
  it('has the vectors’ bytes, and its revocation too', () => {
    for (const { entry, bytes } of vectors.bytes) {
      expect(bytesToHex(operatorEntryBytes(entry as unknown as OperatorEntry))).toBe(bytes);
    }
    expect(bytesToHex(operatorRevokedBytes(revoked.statement))).toBe(vectors.revoked.bytes);
    expect(operatorRevokedProblem(revoked, trusted)).toBeNull();
    expect(operatorRevokedProblem(revoked, ['f'.repeat(64)])).toBe('signer');
  });

  it('gives every case the vectors’ problem, as the Node signer and the relay do', () => {
    for (const c of cases) {
      const at = c.now === undefined ? NOW : Date.parse(c.now);
      expect(operatorEntryProblem(c.signed, trusted, c.revocations ?? [], at), c.note).toBe(
        c.problem,
      );
    }
  });

  it('is verified when the pinned directory key signed it and it is in force', () => {
    const ok = byNote('a national body, every role');
    expect(operatorEntryProblem(ok.signed, trusted, [], NOW)).toBeNull();
    expect(verifiedOperators([ok.signed], [], trusted, NOW).map((e) => e.id)).toEqual([
      'np-health-example',
    ]);
  });

  it('is refused once expired, and ends from a revocation’s date, not before', () => {
    const national = byNote('a national body, every role').signed;
    expect(operatorEntryProblem(national, trusted, [], Date.parse('2027-11-29T00:00:00Z'))).toBe(
      'expired',
    );
    const local = byNote('a local cooperative, a mailbox only').signed;
    expect(operatorEntryProblem(local, trusted, [revoked], NOW)).toBe('revoked');
    expect(
      operatorEntryProblem(local, trusted, [revoked], Date.parse('2026-11-29T00:00:00Z')),
    ).toBeNull();
    // A revocation the app cannot believe ends nothing: being absent from a list ends nothing either.
    const forged = { ...revoked, signature: '0'.repeat(128) };
    expect(operatorEntryProblem(local, trusted, [forged], NOW)).toBeNull();
    expect(verifiedOperators([national, local], [revoked], trusted, NOW).map((e) => e.id)).toEqual([
      'np-health-example',
    ]);
  });

  it('is refused for a kind call O6 does not allow, and a site stands only in its listing', () => {
    expect(OPERATOR_KINDS).toEqual(['national', 'local', 'site']);
    expect(
      operatorEntryProblem(byNote('a kind call O6 does not allow').signed, trusted, [], NOW),
    ).toBe('kind');
    expect(
      operatorEntryProblem(
        byNote('a site on its own: sites ride in their listing').signed,
        trusted,
        [],
        NOW,
      ),
    ).toBe('site_alone');
  });

  it('is refused when a key the app does not pin signed it, even a well-formed one', () => {
    const signed = byNote('signed by a key the app does not pin').signed;
    expect(
      ed25519.verify(
        Uint8Array.from(Buffer.from(signed.signature, 'hex')),
        operatorEntryBytes(signed.entry),
        Uint8Array.from(Buffer.from(signed.signer, 'hex')),
      ),
    ).toBe(true);
    expect(operatorEntryProblem(signed, trusted, [], NOW)).toBe('signer');
    expect(operatorEntryProblem(signed, [...trusted, signed.signer], [], NOW)).toBeNull();
  });
});

describe('a provider’s site entries', () => {
  const listing = { issuedAt: '2026-11-27T00:00:00Z', expiresAt: '2027-11-27T00:00:00Z' };
  const site = vectors.site as unknown as OperatorEntry;

  it('are read from its listing when well formed, of kind site and within the listing’s dates', () => {
    expect(siteEntriesOf([site], listing, NOW).map((s) => s.id)).toEqual(['clinic-example-site-1']);
    expect(siteEntriesOf(undefined, listing, NOW)).toEqual([]);
  });

  it('drop one that is not a site, that has no certificate pin, or that outlives the listing', () => {
    const national = vectors.bytes[0]!.entry as unknown as OperatorEntry;
    const unpinned = { ...site, relay: { ...site.relay!, certPin: null } };
    const longer = { ...site, expiresAt: '2027-12-01T00:00:00Z' };
    expect(siteEntriesOf([national, unpinned, longer], listing, NOW)).toEqual([]);
  });
});

describe('a listing that carries its sites (ADR-38 §4)', () => {
  const withSites = clinicVectors.cases.at(-1) as unknown as SignedClinicEntry;
  const clinicSigner = withSites.signer;
  const during = Date.parse('2026-12-01T00:00:00Z');

  it('verifies with the sites inside its signature, and keeps them through the invite link', () => {
    expect(clinicEntryProblem(withSites, [clinicSigner], during)).toBeNull();
    const decoded = decodeClinicInvite(encodeClinicInvite({ signed: withSites }))!;
    expect(decoded.signed).toEqual({
      entry: withSites.entry,
      signer: withSites.signer,
      signature: withSites.signature,
    });
    expect(clinicEntryProblem(decoded.signed, [clinicSigner], during)).toBeNull();
    const entry = decoded.signed.entry;
    const sites = entry.version === 3 ? siteEntriesOf(entry.sites, entry, during) : [];
    expect(sites.map((s) => [s.id, s.relay?.url])).toEqual([
      ['clinic-example-site-1', 'https://127.0.0.1:7843'],
    ]);
  });

  it('fails its signature when a site is changed, and its shape when a site is not a site', () => {
    const entry = withSites.entry as Extract<SignedClinicEntry['entry'], { version: 3 }>;
    const moved = {
      ...entry,
      sites: [
        {
          ...entry.sites![0]!,
          relay: { ...entry.sites![0]!.relay!, url: 'https://site-2.clinic.localhost:7843' },
        },
      ],
    };
    expect(clinicEntryProblem({ ...withSites, entry: moved }, [clinicSigner], during)).toBe(
      'signature',
    );
    const national = vectors.bytes[0]!.entry as unknown as OperatorEntry;
    expect(
      clinicEntryProblem(
        { ...withSites, entry: { ...entry, sites: [national] } },
        [clinicSigner],
        during,
      ),
    ).toBe('shape');
  });
});

describe('the relays a phone may reach beside its own (PLAN M58-3)', () => {
  const base = cases.find((c) => c.problem === null)!.signed.entry;
  const relay = (url: string) => ({ url, certPin: null, deskEndpoint: null });
  it('are the verified relays once each, a site relay named with its pin (PLAN M58-4)', () => {
    const national = {
      ...base,
      kind: 'national' as const,
      relay: relay('https://relay-a.localhost'),
    };
    const local = { ...base, kind: 'local' as const, relay: relay('https://relay-b.localhost') };
    const again = { ...base, kind: 'local' as const, relay: relay('https://relay-a.localhost') };
    const site = {
      ...base,
      kind: 'site' as const,
      relay: { url: 'https://127.0.0.1:7843', certPin: 'pin', deskEndpoint: 'ab'.repeat(32) },
    };
    const mailboxOnly = { ...base, kind: 'national' as const, relay: null };
    expect(operatorRelayUrls([national, site, local, again, mailboxOnly, site])).toEqual([
      'https://relay-a.localhost',
      'https://127.0.0.1:7843#pin=pin',
      'https://relay-b.localhost',
    ]);
    expect(operatorRelayUrls([])).toEqual([]);
  });
});

describe('the entries valid as of a dated list (PLAN M63-3)', () => {
  const local = byNote('a local cooperative, a mailbox only');
  const entries = [byNote('a national body, every role').signed, local.signed];
  const list = { issuedAt: '2026-12-01T00:00:00Z', revocations: [revoked] };
  const LATER = Date.parse('2026-12-02T00:00:00Z');

  it('reads the list’s revocations beside the held ones, and says the date it is read as of', () => {
    const held = verifiedOperatorsAsOf(entries, [], null, trusted, LATER);
    expect(held.asOf).toBeNull();
    const asOf = verifiedOperatorsAsOf(entries, [], list, trusted, LATER);
    expect(asOf.asOf).toBe('2026-12-01T00:00:00Z');
    expect(asOf.entries.length).toBe(held.entries.length - 1);
    expect(asOf.entries.map((e) => e.id)).not.toContain(revoked.statement.id);
  });

  it('still checks each revocation the list carries', () => {
    const forged = { ...revoked, signer: 'f'.repeat(64) };
    const read = verifiedOperatorsAsOf(
      entries,
      [],
      { ...list, revocations: [forged] },
      trusted,
      NOW,
    );
    expect(read.entries).toEqual(verifiedOperators(entries, [], trusted, NOW));
  });
});
