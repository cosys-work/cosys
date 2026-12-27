/** A payment relationship's id: sixteen random bytes the actor mints. */
export declare const RELATIONSHIP_ID_BYTES = 16;
/** TApp's salt for a relationship key. SOMA's is `cosys-public/pay/v1`, in its kernel. */
export declare const TAPP_PAY_SALT = "tapp-peer/pay/v1";
/** One of the three messages of a payer pairing. Keys, ids, nonces and commitments are lowercase hex. */
export type PayPairingMessage = {
    readonly kind: 'pay-invite';
    readonly actor: string;
    readonly relationship: string;
    readonly commitment: string;
    readonly name: string;
} | {
    readonly kind: 'pay-reply';
    readonly payer: string;
    readonly relationship: string;
    readonly nonce: string;
    readonly name: string;
} | {
    readonly kind: 'pay-reveal';
    readonly relationship: string;
    readonly nonce: string;
};
/** Encodes a payer pairing message. Throws on a field that is not hex of its length, or a long name. */
export declare function encodePayPairingMessage(message: PayPairingMessage): string;
/**
 * Reads a payer pairing message somebody pasted or scanned, or null: for a truncated paste, a
 * caregiver message, or anything else. Whitespace is stripped and the prefix's case ignored, as
 * `decodePairingMessage` does.
 */
export declare function decodePayPairingMessage(input: string): PayPairingMessage | null;
/** The commitment a payer invite carries: to the actor's nonce, bound to her key and the relationship. */
export declare function payCommitment(actor: string, relationship: string, nonce: string): string;
/** Whether a revealed nonce opens the commitment the invite carried. The payer's check. */
export declare function opensPayCommitment(invite: Extract<PayPairingMessage, {
    kind: 'pay-invite';
}>, reveal: Extract<PayPairingMessage, {
    kind: 'pay-reveal';
}>): boolean;
/** What both phones show to confirm a payer pairing: six digits, and no pictures (ADR-18 §4.6). */
export interface PayCode {
    /** Six digits, zero-padded, as a string: `'048213'` is not 48 213. */
    readonly digits: string;
}
/** The code both phones show: from both relationship keys, the relationship and both nonces. */
export declare function payConfirmation(input: {
    readonly actor: string;
    readonly payer: string;
    readonly relationship: string;
    readonly actorNonce: string;
    readonly payerNonce: string;
}): PayCode;
/** The Ed25519 secret for one relationship, from an app's seed under that app's salt. */
export declare function relationshipSecret(seed: Uint8Array, salt: string, relationship: string): Uint8Array;
/** The public relationship key, hex, for a relationship secret. */
export declare function relationshipKey(secret: Uint8Array): string;
/**
 * The relationship id for a payer who is already the actor's caregiver: from the two identity
 * keys their caregiver pairing confirmed, sorted, so both phones derive it alone.
 */
export declare function caregiverRelationshipId(a: string, b: string): string;
/** The caregiver's statement of his relationship key, signed with his identity key (base64). */
export declare function signPayKey(relationship: string, payer: string, identitySecret: Uint8Array): string;
/** Whether a caregiver's statement of his relationship key is signed by the identity she confirmed. */
export declare function verifyPayKey(relationship: string, payer: string, signature: string, identity: string): boolean;
