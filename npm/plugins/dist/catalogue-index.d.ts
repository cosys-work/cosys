import { type SignedListing, type SignedRevocation } from './listing.js';
export declare const INDEX_CONTEXT = "tapp-catalogue-index/v1";
/** An operator's revocation, as `@cosys/peer`'s `operator-directory` signs and reads it. */
export interface IndexedOperatorRevoked {
    readonly statement: {
        readonly version: 1;
        readonly claim: 'revoked';
        readonly id: string;
        readonly revokedAt: string;
    };
    readonly signer: string;
    readonly signature: string;
}
export interface CatalogueIndexStatement {
    readonly version: 1;
    readonly claim: 'index';
    /** When the directory key issued it: the time the list is complete as of. */
    readonly issuedAt: string;
    readonly listings: readonly SignedListing[];
    readonly revoked: readonly SignedRevocation[];
    readonly operatorsRevoked: readonly IndexedOperatorRevoked[];
}
export interface SignedCatalogueIndex {
    readonly statement: CatalogueIndexStatement;
    readonly signer: string;
    readonly signature: string;
}
export declare function indexBytes(statement: CatalogueIndexStatement): Uint8Array;
/**
 * An operator's revocation's bytes: `@cosys/peer`'s `operatorRevokedBytes`, copied so this package
 * imports no other; the tests hold the two equal.
 */
export declare function operatorRevokedBytes(statement: IndexedOperatorRevoked['statement']): Uint8Array;
/**
 * Why a phone refuses an index, or `null`:
 *
 * - `shape`, `signer`, `signature`: not an index one of the trusted keys signed;
 * - `not_yet`: issued more than a day after `now` (a day's grace, as a listing has);
 * - `statement`: a statement in it is not the same key's, or is dated after the index;
 * - `not_newer`: issued no later than the index already held (`heldIssuedAt`), so it would move
 *   the phone's date back.
 */
export type IndexProblem = 'shape' | 'signer' | 'signature' | 'not_yet' | 'statement' | 'not_newer';
export declare function indexProblem(signed: SignedCatalogueIndex, trustedSigners: readonly string[], now?: number, heldIssuedAt?: string): IndexProblem | null;
/** How old the index is at `now`, in whole days: what a phone says beside what it read from it. */
export declare function indexAge(index: SignedCatalogueIndex, now?: number): number;
/**
 * **The catalogue as of the newest index held** (PLAN M63-3): `catalogueIndex` over the listings
 * and revocations the phone holds and those the index carries, with the date it is read as of.
 * `asOf` is `null` when no index is held: then the answer rests only on no revocation having
 * reached the phone, and a screen says so rather than a date.
 */
export declare function catalogueAsOf(listings: readonly SignedListing[], revocations: readonly SignedRevocation[], index: SignedCatalogueIndex | null, trustedSigners: readonly string[], now?: number): {
    readonly listed: ReadonlyMap<string, SignedListing>;
    readonly asOf: string | null;
};
