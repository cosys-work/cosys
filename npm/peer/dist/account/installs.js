import { foldRoster, signRosterRow, verifyRosterRow } from '../group/roster.js';
/**
 * **An account's installs** (ADR-34 §4 as amended 2026-11-08; PLAN M48-2): which apps on her phone
 * act for her one account. A linked app gets an install key of its own, never the account's secret
 * (founder, 2026-11-08, Q1); the account key signs a row that joins the install, and one that
 * retires it, and the list is the fold of those rows, the same in any order. Clinics and family
 * accept an install key the list names, and refuse one retired, so retiring an install cuts off
 * that install alone, as a clinic's roster retires a computer (ADR-35 §4).
 *
 * It is the group roster (`group/roster.ts`) under its own context, so an install row can never
 * pass for a clinic's computer, or the other way: the install key stands where the desk endpoint
 * stands, the account key where the clinic key does, and a retire is final.
 */
const INSTALLS_CONTEXT = 'cosys-account/installs/v1\n';
const HEX_64 = /^[0-9a-f]{64}$/;
const toRoster = (row) => ({
    id: row.id,
    kind: row.kind,
    deviceId: row.deviceId,
    endpointId: row.installKey,
    at: row.at,
    by: null,
    clinicKey: row.accountKey,
    signature: row.signature,
});
/** A join or a retire, signed with the account's seed. */
export function signInstallRow(accountSeed, fields) {
    if (!HEX_64.test(fields.installKey))
        throw new TypeError('an install row names an install key in lowercase hex');
    const signed = signRosterRow(accountSeed, { id: fields.id, kind: fields.kind, deviceId: fields.deviceId, endpointId: fields.installKey, at: fields.at, by: null }, INSTALLS_CONTEXT);
    return { ...fields, accountKey: signed.clinicKey, signature: signed.signature };
}
/** Whether a row is this account's, signed with its key, and well formed. Never throws. */
export function verifyInstallRow(row, accountKey) {
    if (typeof row !== 'object' || row === null)
        return false;
    return verifyRosterRow(toRoster(row), accountKey, INSTALLS_CONTEXT);
}
/** The account's installs: every one that joined, and when it was retired, if it was. */
export function foldInstalls(rows, accountKey) {
    return foldRoster(rows.map(toRoster), accountKey, INSTALLS_CONTEXT).map((member) => ({
        deviceId: member.deviceId,
        installKey: member.endpointId,
        joinedAt: member.joinedAt,
        retiredAt: member.retiredAt,
    }));
}
/** Whether `installKey` acts for the account now: joined, and not retired. */
export function actsForAccount(rows, accountKey, installKey) {
    return foldInstalls(rows, accountKey).some((install) => install.installKey === installKey && install.retiredAt === null);
}
