import { sha256 } from './deps.ts';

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

const LABEL = 'cosys-relay-pool/v1';
const encoder = new TextEncoder();
const MAX_WEIGHT = 16;
const MAX_RELAYS = 16;

/** Why a pool is refused, or null: a release with a bad pool is a bad release, not a smaller one. */
export function relayPoolProblem(pool: readonly PoolRelay[]): string | null {
  if (pool.length > MAX_RELAYS) return `more than ${MAX_RELAYS} relays`;
  if (pool.length > 0 && !pool.some((relay) => relay.listen !== false))
    return 'no relay to listen at';
  if (pool.filter((relay) => relay.listen === false).length > 1)
    return 'two relays joining or leaving at once';
  const seen = new Set<string>();
  for (const { url, weight = 1 } of pool) {
    if (url === '' || /\s/.test(url)) return 'a relay with no usable address';
    if (seen.has(url)) return 'a relay listed twice';
    seen.add(url);
    if (!Number.isInteger(weight) || weight < 1 || weight > MAX_WEIGHT)
      return `a weight outside 1 to ${MAX_WEIGHT}`;
  }
  return null;
}

/** The highest of `weight` draws, so a relay of weight two wins twice as often. Whole bytes only. */
function best(endpointId: string, { url, weight = 1 }: PoolRelay): Uint8Array {
  let top = new Uint8Array(32);
  for (let draw = 0; draw < weight; draw++) {
    const hash = sha256(encoder.encode(`${LABEL}\n${endpointId}\n${url}\n${draw}`));
    if (compare(hash, top) > 0) top = new Uint8Array(hash);
  }
  return top;
}

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) {
    const difference = (a[i] as number) - (b[i] as number);
    if (difference !== 0) return difference;
  }
  return 0;
}

function first(count: number, endpointId: string, pool: readonly PoolRelay[]): readonly string[] {
  return pool
    .map((relay) => ({ url: relay.url, score: best(endpointId, relay) }))
    .sort((a, b) => compare(b.score, a.score) || (a.url < b.url ? -1 : 1))
    .slice(0, count)
    .map(({ url }) => url);
}

/** Where this device listens: its first relay, then the one it moves to while that is silent. */
export function poolHomes(pool: readonly PoolRelay[], endpointId: string): readonly string[] {
  return first(
    2,
    endpointId,
    pool.filter((relay) => relay.listen !== false),
  );
}

/**
 * The relays a dial to `endpointId` names, likeliest first: her first three of the whole list. Her two
 * homes are always among them, also when she holds the release before this one or after it, since one
 * relay at a time joins or leaves.
 */
export function poolDial(pool: readonly PoolRelay[], endpointId: string): readonly string[] {
  return first(3, endpointId, pool);
}
