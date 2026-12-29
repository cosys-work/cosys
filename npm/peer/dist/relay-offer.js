import { bytesToHex, ed25519, hexToBytes } from './deps.js';
import { environment } from './environment.js';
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
const utf8 = (text) => new TextEncoder().encode(text);
/** The bytes an offer's signature covers. */
export function relayOfferBytes(offer) {
    return utf8(`${CONTEXT}\n${JSON.stringify([
        offer.version,
        offer.signer,
        offer.endpointId,
        offer.url,
        offer.certPin,
        offer.issuedAt,
        offer.expiresAt,
    ])}`);
}
/** An offer signed with the owner's identity key, whose public half becomes its `signer`. */
export function signRelayOffer(offer, secretKey) {
    const { endpointId, url, certPin, issuedAt, expiresAt } = offer;
    const whole = {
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
/**
 * Checks an offer against `from`: the identity the reader is paired with, and the endpoint id that
 * identity's own signed record names.
 */
export function relayOfferProblem(offer, from, now = environment().now()) {
    if (typeof offer !== 'object' || offer === null)
        return 'shape';
    const o = offer;
    const text = (value, pattern) => typeof value === 'string' && pattern.test(value);
    const port = typeof o.url === 'string' ? Number(ADDRESS.exec(o.url)?.[1] ?? 0) : 0;
    if (o.version !== 1 ||
        !text(o.signer, HEX64) ||
        !text(o.endpointId, HEX64) ||
        !text(o.certPin, PIN) ||
        !text(o.signature, /^[0-9a-f]{128}$/) ||
        typeof o.issuedAt !== 'string' ||
        typeof o.expiresAt !== 'string' ||
        port < 1 ||
        port > 65_535)
        return 'shape';
    const issued = Date.parse(o.issuedAt);
    const expires = Date.parse(o.expiresAt);
    if (Number.isNaN(issued) || Number.isNaN(expires))
        return 'shape';
    if (o.signer !== from.identityKey || o.endpointId !== from.endpointId)
        return 'another_device';
    const bytes = relayOfferBytes(offer);
    if (!ed25519.verify(hexToBytes(o.signature), bytes, hexToBytes(o.signer)))
        return 'signature';
    if (expires <= issued || expires - issued > RELAY_OFFER_MAX_MS)
        return 'too_long';
    if (issued > now + GRACE_MS)
        return 'not_yet';
    if (expires <= now)
        return 'expired';
    return null;
}
/** The offered relay as a bind names it: its URL with its pin (`cert_pin.rs`). */
export function offeredRelayUrl(offer) {
    return `${offer.url}#pin=${offer.certPin}`;
}
/**
 * The offered relays to use at `now`, the latest offer first and one a device. Pass only offers
 * `relayOfferProblem` passed: this reads dates and no signature, so a kept offer still ends on time.
 */
export function offeredRelays(checked, now = environment().now()) {
    const devices = new Set();
    return [...checked]
        .filter((offer) => Date.parse(offer.expiresAt) > now)
        .sort((a, b) => Date.parse(b.issuedAt) - Date.parse(a.issuedAt))
        .filter(({ endpointId }) => !devices.has(endpointId) && devices.add(endpointId))
        .slice(0, MAX_RELAY_OFFERS)
        .map(offeredRelayUrl);
}
