import { bytesToHex, ed25519, hexToBytes } from './deps.ts';
import { environment } from './environment.ts';

/**
 * **A device's offer to relay for the people it is paired with** (ADR-15 §9 as amended 2026-12-28;
 * PLAN M58-16). While its owner has the switch on, a computer runs a relay that admits its confirmed
 * pairings and nobody else (`packages/peer-relay/src/paired.rs`), and tells each of them this, over the
 * channel they already share: where it is, the pin of its certificate, and when the offer ends.
 *
 * **It names only the device that signed it.** The reader checks the signature against the identity it
 * paired with and the endpoint id that identity's own record names, so nobody can point a peer at a
 * third party's machine. The address is an IPv4 address and a port (iroh's relay
 * client cannot name a bracketed IPv6 host in its handshake): a name would have the reader ask a resolver
 * about a host no release lists.
 *
 * **A way to meet, never a home of choice.** A reader dials through an offered relay, and listens at it
 * only while the relays the release lists are all silent (`listening`). It carries no token of ours:
 * the relay knows its people by their endpoint ids. Past the end time the reader forgets it.
 */
export interface RelayOffer {
  readonly version: 1;
  /** The identity key of the device's owner, hex: the key the reader paired with. */
  readonly signer: string;
  /** The device's endpoint id, hex. */
  readonly endpointId: string;
  /** `https://<ipv4>:<port>`, with no path. */
  readonly url: string;
  /** SHA-256 of the certificate key's SubjectPublicKeyInfo, base64, as a site's entry carries it. */
  readonly certPin: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface SignedRelayOffer extends RelayOffer {
  /** Ed25519 over `relayOfferBytes`, hex. */
  readonly signature: string;
}

const CONTEXT = 'cosys-relay-offer/v1';
/** The longest an offer runs. A device left on renews it. */
export const RELAY_OFFER_MAX_MS = 12 * 60 * 60 * 1000;
/** The offered relays one device uses at a time, the latest first. */
export const MAX_RELAY_OFFERS = 3;
const GRACE_MS = 60_000;

const HEX64 = /^[0-9a-f]{64}$/;
const PIN = /^[A-Za-z0-9+/]{43}=$/;
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const ADDRESS = new RegExp(`^https://${OCTET}(?:\\.${OCTET}){3}:([1-9]\\d{0,4})$`);
const utf8 = (text: string) => new TextEncoder().encode(text);

/** The bytes an offer's signature covers. */
export function relayOfferBytes(offer: RelayOffer): Uint8Array {
  return utf8(
    `${CONTEXT}\n${JSON.stringify([
      offer.version,
      offer.signer,
      offer.endpointId,
      offer.url,
      offer.certPin,
      offer.issuedAt,
      offer.expiresAt,
    ])}`,
  );
}

/** An offer signed with the owner's identity key, whose public half becomes its `signer`. */
export function signRelayOffer(
  offer: Omit<RelayOffer, 'version' | 'signer'>,
  secretKey: Uint8Array,
): SignedRelayOffer {
  const { endpointId, url, certPin, issuedAt, expiresAt } = offer;
  const whole: RelayOffer = {
    version: 1,
    signer: bytesToHex(ed25519.getPublicKey(secretKey)),
    endpointId,
    url,
    certPin,
    issuedAt,
    expiresAt,
  };
  return { ...whole, signature: bytesToHex(ed25519.sign(relayOfferBytes(whole), secretKey)) };
}

/** Why an offer is not used, or null. */
export type RelayOfferProblem =
  'shape' | 'another_device' | 'signature' | 'not_yet' | 'expired' | 'too_long';

/**
 * Checks an offer against `from`: the identity the reader is paired with, and the endpoint id that
 * identity's own signed record names.
 */
export function relayOfferProblem(
  offer: unknown,
  from: { readonly identityKey: string; readonly endpointId: string },
  now: number = environment().now(),
): RelayOfferProblem | null {
  if (typeof offer !== 'object' || offer === null) return 'shape';
  const o = offer as Record<keyof SignedRelayOffer, unknown>;
  const text = (value: unknown, pattern: RegExp): value is string =>
    typeof value === 'string' && pattern.test(value);
  const port = typeof o.url === 'string' ? Number(ADDRESS.exec(o.url)?.[1] ?? 0) : 0;
  if (
    o.version !== 1 ||
    !text(o.signer, HEX64) ||
    !text(o.endpointId, HEX64) ||
    !text(o.certPin, PIN) ||
    !text(o.signature, /^[0-9a-f]{128}$/) ||
    typeof o.issuedAt !== 'string' ||
    typeof o.expiresAt !== 'string' ||
    port < 1 ||
    port > 65_535
  )
    return 'shape';
  const issued = Date.parse(o.issuedAt);
  const expires = Date.parse(o.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return 'shape';
  if (o.signer !== from.identityKey || o.endpointId !== from.endpointId) return 'another_device';
  const bytes = relayOfferBytes(offer as RelayOffer);
  if (!ed25519.verify(hexToBytes(o.signature), bytes, hexToBytes(o.signer))) return 'signature';
  if (expires <= issued || expires - issued > RELAY_OFFER_MAX_MS) return 'too_long';
  if (issued > now + GRACE_MS) return 'not_yet';
  if (expires <= now) return 'expired';
  return null;
}

/** The offered relay as a bind names it: its URL with its pin (`cert_pin.rs`). */
export function offeredRelayUrl(offer: RelayOffer): string {
  return `${offer.url}#pin=${offer.certPin}`;
}

/**
 * The offered relays to use at `now`, the latest offer first and one a device. Pass only offers
 * `relayOfferProblem` passed: this reads dates and no signature, so a kept offer still ends on time.
 */
export function offeredRelays(
  checked: readonly RelayOffer[],
  now: number = environment().now(),
): readonly string[] {
  const devices = new Set<string>();
  return [...checked]
    .filter((offer) => Date.parse(offer.expiresAt) > now)
    .sort((a, b) => Date.parse(b.issuedAt) - Date.parse(a.issuedAt))
    .filter(({ endpointId }) => !devices.has(endpointId) && devices.add(endpointId))
    .slice(0, MAX_RELAY_OFFERS)
    .map(offeredRelayUrl);
}
