/**
 * Who is asking, as far as an address can say: the key the service limits a caller by.
 *
 * A device key costs nothing to make, so a limit per key holds back nobody; an address costs
 * something. The key is `/ip4/<address>`, or `/ip6/<first four groups>::/ipcidr/64`, because one
 * subscriber is usually given a whole /64. Many phones can share one IPv4 address behind a carrier's
 * NAT, so a limit on it is a limit on a neighbourhood.
 *
 * `X-Forwarded-For` is read only when the request came from a trusted proxy. From anywhere else it is
 * the caller's own words.
 *
 * @module
 */

import { isIPv4, isIPv6 } from 'node:net';

/** The key for an address nobody could read. Every such caller shares it, which fails closed. */
export const UNKNOWN_ADDRESS: string = '/unknown';

/** `::ffff:192.0.2.1`, as Node reports an IPv4 caller on a dual-stack socket, is IPv4. */
function unmapped(ip: string): string {
  const match = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  return match?.[1] ?? ip;
}

/** The eight 16-bit groups of an IPv6 address, or null. */
function groups6(ip: string): number[] | null {
  let text = ip.split('%')[0]!;
  // A trailing dotted quad is two groups.
  const quad = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (quad !== null) {
    const [a, b, c, d] = quad.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, quad.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0]!.split(':');
  const tail = halves.length === 2 && halves[1] !== '' ? halves[1]!.split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const parsed = all.map((group) =>
    /^[0-9a-f]{1,4}$/i.test(group) ? Number.parseInt(group, 16) : NaN,
  );
  return parsed.some(Number.isNaN) ? null : parsed;
}

/** The multiaddr key for one address, or `UNKNOWN_ADDRESS` if it is not one. */
export function addressKey(ip: unknown): string {
  const address = unmapped(String(ip ?? '').trim());
  if (isIPv4(address)) return `/ip4/${address}`;
  if (isIPv6(address)) {
    const groups = groups6(address);
    if (groups === null) return UNKNOWN_ADDRESS;
    return `/ip6/${groups
      .slice(0, 4)
      .map((group) => group.toString(16))
      .join(':')}::/ipcidr/64`;
  }
  return UNKNOWN_ADDRESS;
}

/** The same address, written one way, so a configured proxy matches however it is spelled. */
function normal(ip: unknown): string | null {
  const address = unmapped(String(ip ?? '').trim());
  if (isIPv4(address)) return address;
  const groups = isIPv6(address) ? groups6(address) : null;
  return groups === null ? null : groups.map((group) => group.toString(16)).join(':');
}

/** An address as a number and its width in bits, or null. */
function bits(address: string): { readonly value: bigint; readonly width: number } | null {
  if (isIPv4(address)) {
    return {
      value: address.split('.').reduce((sum, octet) => (sum << 8n) | BigInt(octet), 0n),
      width: 32,
    };
  }
  const groups = isIPv6(address) ? groups6(address) : null;
  if (groups === null) return null;
  return { value: groups.reduce((sum, group) => (sum << 16n) | BigInt(group), 0n), width: 128 };
}

/**
 * The trusted proxies: addresses, and ranges written `<address>/<prefix length>`, for a proxy whose
 * address changes, as a cluster's ingress does. Trusting a range is trusting every address in it to
 * write `X-Forwarded-For` honestly, so let nothing but the proxy reach the service from there.
 */
class TrustedProxies extends Set<string> {
  readonly #ranges: { width: number; shift: bigint; network: bigint }[] = [];

  override add(entry: string): this {
    const [address = '', length, extra] = entry.split('/');
    if (length === undefined) {
      const exact = normal(address);
      if (exact === null) throw new Error(`trusted proxies: ${entry} is not an address`);
      return super.add(exact);
    }
    const base = bits(unmapped(address.trim()));
    const prefix = /^\d{1,3}$/.test(length.trim()) ? Number(length) : NaN;
    if (base === null || extra !== undefined || !(prefix >= 0 && prefix <= base.width)) {
      throw new Error(`trusted proxies: ${entry} is not an address or a range`);
    }
    const shift = BigInt(base.width - prefix);
    this.#ranges.push({ width: base.width, shift, network: base.value >> shift });
    return super.add(`${normal(address)}/${prefix}`);
  }

  override has(address: string): boolean {
    if (super.has(address)) return true;
    const caller = bits(address);
    if (caller === null) return false;
    return this.#ranges.some(
      (range) => range.width === caller.width && caller.value >> range.shift === range.network,
    );
  }
}

/** Parses a comma-separated list of addresses and ranges (`10.42.0.0/16`). Anything else throws. */
export function readTrustedProxies(text: string | undefined): Set<string> {
  const proxies = new TrustedProxies();
  for (const entry of String(text ?? '').split(',')) {
    if (entry.trim() !== '') proxies.add(entry.trim());
  }
  return proxies;
}

/**
 * The key for the caller of one request.
 *
 * From a trusted proxy, `X-Forwarded-For` is read from the right, skipping every hop that is
 * itself a trusted proxy: the first one that is not is the address the nearest trusted proxy
 * saw. Entries further left were written by the caller and could say anything.
 */
export function callerKey(
  {
    remoteAddress,
    forwardedFor,
  }: {
    readonly remoteAddress?: string | undefined;
    readonly forwardedFor?: string | readonly string[] | undefined;
  },
  trustedProxies: ReadonlySet<string> = new Set(),
): string {
  const direct = normal(remoteAddress);
  if (direct === null || !trustedProxies.has(direct)) return addressKey(remoteAddress);
  const header = String(forwardedFor ?? '');
  const hops = header
    .split(',')
    .map((hop) => hop.trim())
    .filter((hop) => hop !== '');
  for (let index = hops.length - 1; index >= 0; index -= 1) {
    const hop = normal(hops[index]);
    if (hop === null) return UNKNOWN_ADDRESS;
    if (!trustedProxies.has(hop)) return addressKey(hops[index]);
  }
  // A trusted proxy that forwarded no caller: nobody to tell apart, so the shared key.
  return UNKNOWN_ADDRESS;
}
