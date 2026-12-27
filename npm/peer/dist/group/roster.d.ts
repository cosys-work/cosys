/**
 * The roster (ADR-35 §4; PLAN M51-4; moved here with M51-18): which devices are a group's, here a
 * clinic's computers. The rows' bytes and their context string are the clinic's as signed since
 * M51-4, so nothing stored changes.
 *
 * Which computers are the clinic's. A computer joining and a
 * computer retiring are rows signed with the clinic key, each binding the computer's device id to
 * the iroh endpoint it binds as a desk (`irohDeskEndpointId`). The roster is their fold, and the
 * fold does not depend on the order the rows arrived in, so every desk that holds the same rows
 * holds the same roster. A desk speaks to another desk only when that endpoint is on it.
 *
 * Retiring is final: a retired computer stays retired whatever join row turns up after, because a
 * computer gone for good (lost, stolen, sold) must not come back by replaying its old join row. A
 * computer that is to be used again joins as a new device, as a reinstall already does.
 */
export type RosterKind = 'join' | 'retire';
export interface RosterFields {
    /** A ULID, made where the row was signed. */
    readonly id: string;
    readonly kind: RosterKind;
    readonly deviceId: string;
    /** The desk endpoint, lowercase hex. */
    readonly endpointId: string;
    readonly at: string;
    /** The staff id of the person who retired a computer; null for a computer's own join. */
    readonly by: string | null;
}
export interface RosterRow extends RosterFields {
    /** The clinic key the row is signed with, lowercase hex. */
    readonly clinicKey: string;
    readonly signature: string;
}
export interface RosterMember {
    readonly deviceId: string;
    readonly endpointId: string;
    readonly joinedAt: string;
    readonly retiredAt: string | null;
}
/**
 * Which roster a row belongs to, by the context its signature covers. The clinic's computers are
 * the default, so every row signed since M51-4 reads as before; an account's installs (PLAN M48-2,
 * `account/installs.ts`) sign under their own, so a row of one can never pass for the other.
 */
export type RosterContext = string;
export declare function signRosterRow(seed: Uint8Array, fields: RosterFields, context?: RosterContext): RosterRow;
/** Whether the row is this clinic's, signed with its key, and well formed. Never throws. */
export declare function verifyRosterRow(row: RosterRow, clinicKey: string, context?: RosterContext): boolean;
/**
 * The roster: every computer that joined, with the endpoint of its latest join (by id) and when it
 * was retired, if it was (the earliest retire). Rows not signed with this clinic's key are left
 * out. A retire with no join yet held is kept, so the join that arrives later stays retired.
 */
export declare function foldRoster(rows: readonly RosterRow[], clinicKey: string, context?: RosterContext): readonly RosterMember[];
/** Whether a device has a row on the roster at all, joined or retired. */
export declare function onRosterAtAll(rows: readonly RosterRow[], clinicKey: string, deviceId: string): boolean;
/** The endpoints a desk speaks to: every computer joined and not retired (`Desk::set_roster`). */
export declare function activeEndpoints(members: readonly RosterMember[]): readonly string[];
