import { type ConnectionPath, type PeerTransport } from './transport.js';
/** The faults a loopback network starts with. */
export interface LoopbackFaults {
    /**
     * Break every live stream once this many bytes have crossed it, in either direction.
     * The ADR's "kill the app mid-transfer": from the protocol's side, a killed app and a lost
     * tunnel are the same event.
     */
    cutAfterBytes?: number;
    /** Keys that cannot currently be dialled, and cannot dial. Airplane mode. */
    offline?: ReadonlySet<string>;
}
/** An in-memory network that peers join by public key, for tests. */
export interface LoopbackNetwork {
    /**
     * Adds a peer under `publicKey` and returns its transport. `path` (default `direct`) is what
     * streams dialled to this peer report as their path.
     */
    join(publicKey: Uint8Array, path?: ConnectionPath): PeerTransport;
    /** Takes a peer off the network, or puts it back: an offline peer cannot dial or be dialled. */
    setOffline(publicKey: Uint8Array, offline: boolean): void;
    /** Break live streams after this many more bytes. `null` clears the fault. */
    cutAfter(bytes: number | null): void;
    /** Total bytes that have crossed the network — the harness's throughput denominator. */
    readonly bytes: () => number;
}
/**
 * A loopback network with the given faults. Dialling a key that has not joined, or one that is
 * offline, rejects with `PeerStreamError`; a cut breaks every live stream with the same error.
 */
export declare function createLoopbackNetwork(faults?: LoopbackFaults): LoopbackNetwork;
