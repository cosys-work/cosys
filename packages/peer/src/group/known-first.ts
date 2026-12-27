import { dialTarget } from '../iroh.ts';

/**
 * Discovery with known addresses (ADR-35 §1, §6; PLAN M51-9; moved here with M51-18): a peer this
 * device has met on one network, a clinic's desk or a family member's phone, is dialled first at the
 * addresses it was last known at, with no relay; one that does not answer there (she is not in the
 * room, its address moved) is left quiet for a while and dialled at its endpoint through the relay
 * instead. Pure: the caller holds the book and the clock.
 */

export interface KnownAddresses {
  readonly endpointId: string;
  readonly addresses: readonly string[];
}

/** How long a peer that did not answer at its known addresses is dialled through the relay only. */
export const KNOWN_QUIET_MS = 5 * 60 * 1000;

/**
 * A dialler that tries known addresses first. `known` reads the book, `relayed` the target through
 * the relay; `failed` is called by whoever dialled when a known target did not answer, and keeps
 * that peer quiet for `quietMs`.
 */
export function knownFirst(options: {
  readonly known: (peer: string) => Promise<KnownAddresses | null>;
  readonly relayed: (peer: string) => Promise<string | null>;
  readonly now?: () => number;
  readonly quietMs?: number;
  /**
   * Peer → when it may be dialled at its known addresses again. Pass one that outlives this
   * dialler (a module's) when the transport is made again often, so a quiet peer stays quiet.
   */
  readonly quiet?: Map<string, number>;
}): { target(peer: string): Promise<string | null>; failed(peer: string): boolean } {
  const now = options.now ?? Date.now;
  const quietMs = options.quietMs ?? KNOWN_QUIET_MS;
  const quietUntil = options.quiet ?? new Map<string, number>();
  const dialledKnown = new Set<string>();
  return {
    async target(peer) {
      dialledKnown.delete(peer);
      if ((quietUntil.get(peer) ?? 0) <= now()) {
        const held = await options.known(peer);
        if (held !== null && held.addresses.length > 0) {
          dialledKnown.add(peer);
          return dialTarget(held.endpointId, held.addresses);
        }
      }
      return options.relayed(peer);
    },
    failed(peer) {
      if (!dialledKnown.has(peer)) return false;
      dialledKnown.delete(peer);
      quietUntil.set(peer, now() + quietMs);
      return true;
    },
  };
}
