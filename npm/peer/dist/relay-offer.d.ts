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
/** The longest an offer runs. A device left on renews it. */
export declare const RELAY_OFFER_MAX_MS: number;
/** The offered relays one device uses at a time, the latest first. */
export declare const MAX_RELAY_OFFERS = 3;
/** The bytes an offer's signature covers. */
export declare function relayOfferBytes(offer: RelayOffer): Uint8Array;
/** An offer signed with the owner's identity key, whose public half becomes its `signer`. */
export declare function signRelayOffer(offer: Omit<RelayOffer, 'version' | 'signer'>, secretKey: Uint8Array): SignedRelayOffer;
/** Why an offer is not used, or null. */
export type RelayOfferProblem = 'shape' | 'another_device' | 'signature' | 'not_yet' | 'expired' | 'too_long';
/**
 * Checks an offer against `from`: the identity the reader is paired with, and the endpoint id that
 * identity's own signed record names.
 */
export declare function relayOfferProblem(offer: unknown, from: {
    readonly identityKey: string;
    readonly endpointId: string;
}, now?: number): RelayOfferProblem | null;
/** The offered relay as a bind names it: its URL with its pin (`cert_pin.rs`). */
export declare function offeredRelayUrl(offer: RelayOffer): string;
/**
 * The offered relays to use at `now`, the latest offer first and one a device. Pass only offers
 * `relayOfferProblem` passed: this reads dates and no signature, so a kept offer still ends on time.
 */
export declare function offeredRelays(checked: readonly RelayOffer[], now?: number): readonly string[];
