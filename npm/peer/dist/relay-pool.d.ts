/**
 * **Which of our relays a device uses, when there are several** (ADR-15 §9 as amended 2026-12-28).
 *
 * Relays do not talk to each other, so two devices meet only at a relay both are connected to, and a
 * load balancer in front of several would part them. Instead every device ranks the pool by its own
 * endpoint id. It listens at its first relay, and moves to its second while the first does not
 * answer. Whoever dials it works out the same two from the same id and names both, so nothing has to
 * be published or looked up when it moves.
 *
 * The ranking is a rendezvous hash: taking a relay away moves only the devices that used it, and
 * they move to a relay their peers already dial. A relay's `weight` is its share of the devices.
 *
 * **A relay joins and leaves over two releases.** A device with an older list cannot name a relay it
 * has never heard of. So a new relay is listed with `listen: false` first: devices dial through it and
 * none listens there. Once that release is everywhere, it turns to true. Leaving is the same in
 * reverse, and only then is the relay switched off. One relay moves at a time.
 */
export interface PoolRelay {
    readonly url: string;
    /** Its share of the devices, a whole number from 1 to 16. One when absent. */
    readonly weight?: number;
    /** False while it joins or leaves the pool: dialled through, never listened at. */
    readonly listen?: boolean;
}
/** Why a pool is refused, or null: a release with a bad pool is a bad release, not a smaller one. */
export declare function relayPoolProblem(pool: readonly PoolRelay[]): string | null;
/** Where this device listens: its first relay, then the one it moves to while that is silent. */
export declare function poolHomes(pool: readonly PoolRelay[], endpointId: string): readonly string[];
/**
 * The relays a dial to `endpointId` names, likeliest first: her first three of the whole list. Her two
 * homes are always among them, also when she holds the release before this one or after it, since one
 * relay at a time joins or leaves.
 */
export declare function poolDial(pool: readonly PoolRelay[], endpointId: string): readonly string[];
