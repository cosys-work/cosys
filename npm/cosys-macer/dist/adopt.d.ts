import { type Adopt, type Ref } from './generated.js';
/**
 * **Which adoption a party's devices follow** (`spec/Macer/Kernel/Adopt.lean`, `latestAdoption`;
 * ADR-21 §7 as amended 2026-12-12; PLAN M62-1). An adoption counts for a party when the party signed
 * it (a person for her own devices) or a seal under the `seal_rule` naming the party's administrators
 * covers it (an organisation for its computers). Of those for a product, the devices follow the
 * latest on the timeline. The answer depends on the rows held, not the order they arrived
 * (`latestAdoption_perm`), and a later adoption replaces it, so it is read as held
 * (`latestAdoption_asks_absence`; ADR-27 §10.3). `vectors.test.ts` reproduces the spec's cases,
 * and their releases for `mayInstall` (PLAN M62-2).
 */
export interface Adoption<K> {
    /** Its place on the timeline (ADR-35 §2: time, device, id), distinct for distinct rows. */
    readonly pos: string;
    readonly author: K;
    /** Whether a seal under the party's administrators' rule covers it. */
    readonly sealed: boolean;
    readonly adopt: Adopt;
}
/** Whether `a` counts for `party`'s devices: the party signed it, or a seal covers it. */
export declare function counts<K>(party: K, a: Adoption<K>, same: (x: K, y: K) => boolean): boolean;
/** The adoption of `product` that `party`'s devices follow: the latest that counts, if any. */
export declare function latestAdoption<K>(party: K, product: string, rows: readonly Adoption<K>[], same: (x: K, y: K) => boolean): Adoption<K> | undefined;
/**
 * A release as a device sees it (`Release` in the spec; PLAN M62-2): the record or blob an adoption
 * names it by, its product, whether the publisher's signature over it verifies, and whether its
 * listing is in force (neither revoked nor lapsed).
 */
export interface Release {
    readonly release: Ref;
    readonly product: string;
    readonly signed: boolean;
    readonly listed: boolean;
}
/**
 * **Whether `party`'s device installs `release`** (`mayInstall`; PLAN M62-2): the latest adoption of
 * its product that counts names it, and it is signed and listed. A release no adoption names, one a
 * later adoption replaced, an unsigned one and one whose listing has ended are all refused. Two
 * devices holding the same rows decide alike (`mayInstall_perm`), and at most one release of a
 * product installs (`mayInstall_unique`).
 */
export declare function mayInstall<K>(party: K, rows: readonly Adoption<K>[], release: Release, same: (x: K, y: K) => boolean): boolean;
