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
/** The key for an address nobody could read. Every such caller shares it, which fails closed. */
export declare const UNKNOWN_ADDRESS: string;
/** The multiaddr key for one address, or `UNKNOWN_ADDRESS` if it is not one. */
export declare function addressKey(ip: unknown): string;
/** Parses a comma-separated list of addresses and ranges (`10.42.0.0/16`). Anything else throws. */
export declare function readTrustedProxies(text: string | undefined): Set<string>;
/**
 * The key for the caller of one request.
 *
 * From a trusted proxy, `X-Forwarded-For` is read from the right, skipping every hop that is
 * itself a trusted proxy: the first one that is not is the address the nearest trusted proxy
 * saw. Entries further left were written by the caller and could say anything.
 */
export declare function callerKey({ remoteAddress, forwardedFor, }: {
    readonly remoteAddress?: string | undefined;
    readonly forwardedFor?: string | readonly string[] | undefined;
}, trustedProxies?: ReadonlySet<string>): string;
