/**
 * The seam the two spikes meet at.
 *
 * ADR-14 §Decision gives Spike A "a Rust crate exposing `bind`, `connect(key)`, `open_bi`,
 * and a byte-stream API" and Spike B "Hyperswarm + one Hypercore per device". Written out
 * as interfaces, those are the same interface: *reach a device by its public key, and get a
 * duplex of bytes*. Everything above this file is written once and measured twice.
 *
 * What is deliberately **not** here:
 *
 * - **No discovery.** Pairing (a scanned QR in A, a blind-pairing invite in B) produces a
 *   public key by means the transport owns. This interface starts once a key is known.
 * - **No reliability guarantees beyond "in order or not at all".** Both candidates give
 *   ordered streams (QUIC in A, Hypercore in B). The session layer assumes a stream can
 *   stop at any byte, and never that it can arrive scrambled.
 * - **No store-and-forward.** §Context's always-on node is a peer like any other: the mirror
 *   holds sealed frames addressed to a key, so to this interface it is simply a device that
 *   is always dialable.
 */
/** Thrown when a stream ends in the middle of something the session was reading. */
export class PeerStreamError extends Error {
    /** A stream error with `message` as its explanation. */
    constructor(message) {
        super(message);
        this.name = 'PeerStreamError';
    }
}
