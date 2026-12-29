import { describe, expect, it } from 'vitest';

import {
  PAY_KIND_SPECS,
  PAY_MODALITY,
  bytesToHex,
  ed25519,
  openMessage,
  registerKinds,
  requestMessage,
  syncEntrySchema,
  toBase64,
  type PayRequest,
} from '../src/deps.ts';
import {
  bridgeEntryBytes,
  type BridgeDirectoryEntry,
  type SignedBridgeEntry,
} from '../src/bridge-directory.ts';
import { clinicEntryBytes, type ClinicDirectoryEntryV3, type SignedClinicEntry } from '../src/clinic.ts';
import { relationshipKey, relationshipSecret } from '../src/pay-pairing.ts';
import {
  cosignPayRequest,
  forwardPayStatus,
  mayForwardPay,
  payRecipients,
  payRoute,
  payRow,
  readPayRow,
  signPayStatus,
  verifyPayDraft,
  verifyPayOpen,
  verifyPayRequest,
  verifyPayRequestFrom,
  signedByRelationship,
  verifyPayStatus,
  verifyPayStatusFrom,
} from '../src/pay-rows.ts';

// A process that holds pay rows registers the class, as `@cosys/record/pay-kinds` does.
registerKinds(PAY_MODALITY, PAY_KIND_SPECS);

const seed = (b: number) => new Uint8Array(32).fill(b);
const hex = (secret: Uint8Array) => bytesToHex(ed25519.getPublicKey(secret));
const sign = (message: Uint8Array, secret: Uint8Array) => toBase64(ed25519.sign(message, secret));

/** The mother in TApp, her clinic, her son in SOMA (his key for this relationship), the bridge. */
const MOTHER = seed(1);
const CLINIC = seed(2);
const RELATIONSHIP = '00112233445566778899aabbccddeeff';
const SON = relationshipSecret(seed(3), 'cosys-public/pay/v1', RELATIONSHIP);
const BRIDGE = seed(4);
const STRANGER = seed(9);
/** The clinician who co-signs for the clinic, by her staff key (ADR-20 §4; ADR-28 §3 item 5). */
const DOCTOR = { role: 'clinician', name: 'Dr Example', secret: seed(5) };
const AT = '2026-11-05T06:00:00.000Z';

function request(): PayRequest {
  const body = {
    requestId: '01JC0000000000000000000000',
    deviceId: 'mother-phone',
    actor: hex(MOTHER),
    modality: 'health' as const,
    mode: 'cosys' as const,
    payerKey: relationshipKey(SON),
    payee: { org: hex(CLINIC), account: { kind: 'vpa' as const, value: 'clinic-desk' } },
    payerIn: 'nepal' as const,
    amount: { minor: 150000, currency: 'NPR' as const },
    purpose: 'health_service' as const,
    reference: 'INV-2026-0042',
    createdAt: '2026-11-05T05:00:00.000Z',
    expiresAt: '2026-11-11T10:00:00.000Z',
  };
  const message = requestMessage(body);
  return cosignPayRequest(
    { ...body, signatures: { actor: sign(message, MOTHER) } },
    { secret: CLINIC, cosigner: DOCTOR },
  );
}

function open(signer = SON, rail = 'rail-wallet') {
  const body = {
    id: '01JC00000000000000000000PN',
    requestId: request().requestId,
    rail,
    deviceId: 'son-phone',
    at: AT,
  };
  return { ...body, signature: sign(openMessage(body), signer) };
}

function status(signer = BRIDGE, change: Record<string, unknown> = {}) {
  return signPayStatus(
    {
      id: '01JC0000000000000000000ST1',
      requestId: request().requestId,
      deviceId: 'estate-r2p-1',
      status: 'sent',
      rail: 'rail-wallet',
      railId: 'pidx1',
      handle: { kind: 'link', value: 'payment-link-for-pidx1' },
      at: AT,
      ...change,
    },
    signer,
  );
}

const entry = (key: string) =>
  ({
    entry: { bridgeKey: key, kinds: ['pay:status'], protocols: ['r2p'] },
    signer: 'f'.repeat(64),
    signature: 'sig',
  }) as unknown as SignedBridgeEntry;

describe('the pay: class, from a TApp actor to a clinic payee and a SOMA payer', () => {
  it('round-trips a request, its open and each status as rows the substrate accepts', () => {
    const req = request();
    const rows = [
      payRow({ kind: 'pay:request', request: req }, AT),
      payRow({ kind: 'pay:open', open: open() }, AT),
      payRow({ kind: 'pay:status', status: status() }, AT),
      payRow(
        {
          kind: 'pay:status',
          status: status(BRIDGE, {
            id: '01JC0000000000000000000ST2',
            status: 'paid',
            railTxnId: 't1',
            handle: undefined,
          }),
        },
        AT,
      ),
    ];
    for (const row of rows) expect(syncEntrySchema.safeParse(row).success).toBe(true);

    // The clinic and the son each keep her request, signed by both.
    expect(verifyPayRequest(rows[0]!)).toEqual({ request: req });
    // The bridge keeps the son's open; the parties keep each status from the bridge she chose.
    expect(verifyPayOpen(rows[1]!, req)).toMatchObject({ open: { rail: 'rail-wallet' } });
    expect(verifyPayStatus(rows[2]!, req, hex(BRIDGE))).toMatchObject({
      status: { status: 'sent' },
    });
    expect(verifyPayStatus(rows[3]!, req, hex(BRIDGE))).toMatchObject({
      status: { status: 'paid' },
    });
  });

  it('refuses a request the clinic did not co-sign, or one changed after signing', () => {
    const req = request();
    const unsigned = { ...req, signatures: { ...req.signatures, payee: req.signatures.actor } };
    expect(verifyPayRequest(payRow({ kind: 'pay:request', request: unsigned }, AT))).toEqual({
      refused: 'signature',
    });
    const raised = { ...req, amount: { minor: 9_000_000, currency: 'NPR' as const } };
    expect(verifyPayRequest(payRow({ kind: 'pay:request', request: raised }, AT))).toEqual({
      refused: 'signature',
    });
  });

  it('refuses an open not signed by the payer key the request names', () => {
    const req = request();
    expect(verifyPayOpen(payRow({ kind: 'pay:open', open: open(STRANGER) }, AT), req)).toEqual({
      refused: 'signature',
    });
    expect(verifyPayOpen(payRow({ kind: 'pay:open', open: open(MOTHER) }, AT), req)).toEqual({
      refused: 'signature',
    });
    // His key for another relationship is not this one's.
    const elsewhere = relationshipSecret(seed(3), 'cosys-public/pay/v1', 'ff'.repeat(16));
    expect(verifyPayOpen(payRow({ kind: 'pay:open', open: open(elsewhere) }, AT), req)).toEqual({
      refused: 'signature',
    });
  });

  it('refuses a status from a bridge the request was not sent to, and a forged one', () => {
    const req = request();
    expect(
      verifyPayStatus(
        payRow({ kind: 'pay:status', status: status(STRANGER) }, AT),
        req,
        hex(BRIDGE),
      ),
    ).toEqual({
      refused: 'not_its_bridge',
    });
    const forged = { ...status(), status: 'paid' as const };
    expect(
      verifyPayStatus(payRow({ kind: 'pay:status', status: forged }, AT), req, hex(BRIDGE)),
    ).toEqual({
      refused: 'signature',
    });
  });

  it('refuses a signed body moved onto another row', () => {
    const row = payRow({ kind: 'pay:status', status: status() }, AT);
    expect(readPayRow({ ...row, id: '01JC0000000000000000000ST9' })).toEqual({ refused: 'header' });
    expect(readPayRow({ ...row, deviceId: 'another' })).toEqual({ refused: 'header' });
    expect(readPayRow({ ...row, kind: 'pay:open' })).toEqual({ refused: 'shape' });
  });
});

describe('where pay rows travel: to the request parties only', () => {
  const req = request();
  const third = hex(STRANGER);

  it('her request goes to the clinic and the son, and to nobody else', () => {
    expect(payRecipients('pay:request', req, 'actor')).toEqual([hex(CLINIC), relationshipKey(SON)]);
    expect(mayForwardPay('pay:request', req, 'actor', third)).toBe(false);
    // The clinic and the son never pass her request on.
    expect(payRecipients('pay:request', req, 'payee')).toEqual([]);
    expect(payRecipients('pay:request', req, 'payer')).toEqual([]);
  });

  it('a status is forwarded only by her phone, whole, with the bridge entry beside it, and never to a third peer', () => {
    const row = payRow({ kind: 'pay:status', status: status() }, AT);
    const forward = forwardPayStatus(row, req, entry(hex(BRIDGE)));
    expect(forward).toMatchObject({ to: [hex(CLINIC), relationshipKey(SON)], row });
    expect(forward?.to).not.toContain(third);
    expect(forwardPayStatus(row, req, entry(third))).toBeNull();
    for (const holder of ['payee', 'payer', 'bridge'] as const) {
      expect(payRecipients('pay:status', req, holder)).toEqual([]);
      expect(mayForwardPay('pay:status', req, holder, hex(CLINIC))).toBe(false);
    }
  });

  it('an open reaches no peer at all: it goes to the bridge', () => {
    for (const holder of ['actor', 'payee', 'payer', 'bridge'] as const)
      expect(payRecipients('pay:open', req, holder)).toEqual([]);
  });
});

describe('the pay route around a peer’s view', () => {
  const req = request();
  const draft = { ...req, signatures: { actor: req.signatures.actor } };
  const draftRow = payRow({ kind: 'pay:request', request: draft }, AT);
  const signedRow = payRow({ kind: 'pay:request', request: req }, AT);
  const statusRow = payRow({ kind: 'pay:status', status: status() }, AT);
  const openRow = payRow({ kind: 'pay:open', open: open() }, AT);
  const options = {
    requests: new Map([[req.requestId, req]]),
    sentTo: new Map([[req.requestId, entry(hex(BRIDGE))]]),
  };
  const sees = (peer: string) => {
    const view = payRoute(peer, null, options);
    return [draftRow, signedRow, statusRow, openRow].map(
      (row) => view?.project(row) !== null && view?.project(row) !== undefined,
    );
  };

  it('sends her draft to the clinic alone, and the co-signed request and its status to both parties', () => {
    expect(sees(hex(CLINIC))).toEqual([true, true, true, false]);
    expect(sees(relationshipKey(SON))).toEqual([false, true, true, false]);
  });

  it('sends a third peer nothing, and leaves every other row to the share it rides on', () => {
    expect(sees(hex(STRANGER))).toEqual([false, false, false, false]);
    const inner = {
      name: 'grant:full',
      attachments: true,
      project: (row: { kind: string }) => (row.kind === 'note' ? row : null),
    };
    const view = payRoute(hex(STRANGER), inner as never, options);
    expect(view?.project({ ...statusRow, kind: 'note' })).not.toBeNull();
  });

  it('puts the bridge entry beside a forwarded status', () => {
    const view = payRoute(hex(CLINIC), null, options);
    view?.project(statusRow);
    expect(view?.companion?.(statusRow)).toEqual(entry(hex(BRIDGE)));
  });

  it('keeps a draft only with her own signature, and never as a co-signed request', () => {
    expect(verifyPayDraft(draftRow)).toEqual({ draft });
    expect(verifyPayRequest(draftRow)).toEqual({ refused: 'signature' });
    expect(verifyPayDraft(signedRow)).toEqual({ refused: 'shape' });
    const forged = { ...draft, signatures: { actor: sign(requestMessage(draft), STRANGER) } };
    expect(verifyPayDraft(payRow({ kind: 'pay:request', request: forged }, AT))).toEqual({
      refused: 'signature',
    });
  });
});

describe('calls 16 and 18: her relationship signature, and a bridge the operator vouched for', () => {
  const OPERATOR = seed(8);
  const signedEntry = (kinds: string[], protocols: string[]): SignedBridgeEntry => {
    const entry = {
      version: 1,
      bridgeKey: hex(BRIDGE),
      name: 'Payments',
      operator: 'Estate operator',
      clinicKey: null,
      protocols,
      kinds,
      tier: { name: 'standard' },
      backupWindowDays: 0,
      issuedAt: '2026-11-01T00:00:00.000Z',
      expiresAt: '2027-11-01T00:00:00.000Z',
    } as unknown as BridgeDirectoryEntry;
    return {
      entry,
      signer: hex(OPERATOR),
      signature: bytesToHex(ed25519.sign(bridgeEntryBytes(entry), OPERATOR)),
    };
  };
  const now = Date.parse(AT);

  it('takes a status from a payment bridge the operator signed, and from no other', () => {
    const row = payRow({ kind: 'pay:status', status: status() }, AT);
    const good = signedEntry(['pay:status'], ['r2p']);
    expect(verifyPayStatusFrom(row, request(), good, [hex(OPERATOR)], now)).toHaveProperty(
      'status',
    );
    expect(verifyPayStatusFrom(row, request(), good, [hex(STRANGER)], now)).toEqual({
      refused: 'not_its_bridge',
    });
    const labOnly = signedEntry(['bridge:import'], ['fhir']);
    expect(verifyPayStatusFrom(row, request(), labOnly, [hex(OPERATOR)], now)).toEqual({
      refused: 'not_its_bridge',
    });
  });

  it('lets the payer check her signature with the key he paired with', () => {
    const MINE = relationshipSecret(seed(1), 'tapp-peer/pay/v1', RELATIONSHIP);
    const req = request();
    const signed = {
      ...req,
      signatures: { ...req.signatures, relationship: sign(requestMessage(req), MINE) },
    };
    expect(signedByRelationship(signed, relationshipKey(MINE))).toBe(true);
    expect(signedByRelationship(req, relationshipKey(MINE))).toBe(false);
    expect(signedByRelationship(signed, relationshipKey(SON))).toBe(false);
  });
});

describe("a payer's check of the payee against the directory (ADR-28 §3 as amended; PLAN M31-7)", () => {
  const OPERATOR = seed(6);
  const NOW = Date.parse('2026-11-06T00:00:00Z');
  const listing = (key: string, signer = OPERATOR, rails = ['rail-wallet']): SignedClinicEntry => {
    const entry: ClinicDirectoryEntryV3 = {
      version: 3,
      clinicKey: key,
      name: 'Example Clinic',
      registration: 'TEST-0001',
      tier: { name: 'free', activeLimit: 10 },
      backupWindowDays: 30,
      issuedAt: '2026-10-01T00:00:00.000Z',
      expiresAt: '2027-09-30T00:00:00.000Z',
      providerType: 'clinic',
      hfrCode: null,
      licence: { authority: 'DoHS', number: 'LIC-1' },
      checks: ['registration', 'licence', 'council:nmc'],
      rails,
    };
    return {
      entry,
      signer: hex(signer),
      signature: bytesToHex(ed25519.sign(clinicEntryBytes(entry), signer)),
    };
  };
  const row = (r: PayRequest) => payRow({ kind: 'pay:request', request: r }, AT);
  const trusted = [hex(OPERATOR)];

  it('believes a request beside its payee’s listing, and offers the listing’s rails', () => {
    expect(
      verifyPayRequestFrom(row(request()), listing(hex(CLINIC)), trusted, { now: NOW }),
    ).toMatchObject({
      rails: ['rail-wallet'],
    });
  });

  it('refuses a request co-signed by a second key the actor holds: that key is listed nowhere', () => {
    const SECOND = seed(7);
    const body = { ...request(), payee: { ...request().payee, org: hex(SECOND) } };
    const { signatures: _s, ...unsigned } = body;
    const message = requestMessage(unsigned);
    const forged = {
      ...unsigned,
      ...cosignPayRequest(
        { ...unsigned, signatures: { actor: sign(message, MOTHER) } },
        { secret: SECOND, cosigner: { ...DOCTOR, secret: SECOND } },
      ),
    };
    expect(verifyPayRequest(row(forged))).toMatchObject({
      request: { payee: { org: hex(SECOND) } },
    });
    expect(verifyPayRequestFrom(row(forged), listing(hex(CLINIC)), trusted, { now: NOW })).toEqual({
      refused: 'unlisted',
    });
    expect(
      verifyPayRequestFrom(row(forged), listing(hex(SECOND), STRANGER), trusted, { now: NOW }),
    ).toEqual({
      refused: 'unlisted',
    });
  });

  it('refuses an unlisted, an expired and an ended clinic, and a request whose actor is its payee', () => {
    expect(
      verifyPayRequestFrom(row(request()), listing(hex(CLINIC)), trusted, {
        now: Date.parse('2028-01-01'),
      }),
    ).toEqual({
      refused: 'unlisted',
    });
    expect(
      verifyPayRequestFrom(row(request()), listing(hex(CLINIC)), trusted, {
        now: NOW,
        ended: new Set([hex(CLINIC)]),
      }),
    ).toEqual({ refused: 'unlisted' });
    const body = { ...request(), actor: hex(CLINIC) };
    const { signatures: _s, ...unsigned } = body;
    const message = requestMessage(unsigned);
    const own = {
      ...unsigned,
      ...cosignPayRequest(
        { ...unsigned, signatures: { actor: sign(message, CLINIC) } },
        { secret: CLINIC, cosigner: DOCTOR },
      ),
    };
    expect(verifyPayRequest(row(own))).toEqual({ refused: 'own_request' });
  });
});
