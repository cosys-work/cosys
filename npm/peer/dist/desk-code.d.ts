/**
 * A desk's code (ADR-35 §1; PLAN M51-9): which of the clinic's computers this is and where it is on
 * the clinic's network, for a phone in the room to dial with no relay.
 *
 * `cosys-desk:1/<clinic key>/<desk endpoint id>/<ip:port>,<ip:port>`
 *
 * It sits beside the clinic's pairing code rather than inside it. The pairing code is an entry the
 * operator signed, and a phone on an earlier version refuses one with more fields than it knows, so
 * a desk address added to it would stop those phones pairing. A phone that does not know this code
 * never reads it. Nothing in it is believed: the session's handshake proves the clinic's key, so a
 * code that names a wrong endpoint fails to connect and the phone falls back to the relay.
 *
 * @module
 */
export declare const DESK_CODE_PREFIX = "cosys-desk:1/";
export interface DeskCode {
    /** The clinic key, lowercase hex: which paired clinic this desk is. */
    readonly clinicKey: string;
    /** The desk's own endpoint id, lowercase hex (`irohDeskEndpointId`). */
    readonly endpointId: string;
    /** Where it is bound on the clinic's network, `ip:port` or `[ipv6]:port`. */
    readonly addresses: readonly string[];
}
/** As many addresses as a computer on one network has use for. */
export declare const MAX_DESK_ADDRESSES = 8;
export declare function encodeDeskCode(code: DeskCode): string;
/** The desk code in a scanned or typed text, or null for anything else. Whitespace is ignored. */
export declare function decodeDeskCode(input: string): DeskCode | null;
