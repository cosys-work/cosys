import { bytesToHex, ed25519, hexToBytes } from '../deps.js';
const sign = ed25519.sign;
const signingPublicKey = ed25519.getPublicKey;
const verifySignature = ed25519.verify;
const CONTEXT = 'cosys-clinic/roster/v1\n';
const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;
/** What the signature covers, in one fixed key order, so the bytes are the same on every desk. */
function message(fields, clinicKey, context) {
    const body = JSON.stringify([clinicKey, fields.id, fields.kind, fields.deviceId, fields.endpointId, fields.at, fields.by]);
    return new TextEncoder().encode(context + body);
}
export function signRosterRow(seed, fields, context = CONTEXT) {
    if (!HEX_64.test(fields.endpointId))
        throw new TypeError('a roster row names a desk endpoint in lowercase hex');
    const clinicKey = bytesToHex(signingPublicKey(seed));
    const row = { id: fields.id, kind: fields.kind, deviceId: fields.deviceId, endpointId: fields.endpointId, at: fields.at, by: fields.by };
    return { ...row, clinicKey, signature: bytesToHex(sign(message(row, clinicKey, context), seed)) };
}
/** Whether the row is this clinic's, signed with its key, and well formed. Never throws. */
export function verifyRosterRow(row, clinicKey, context = CONTEXT) {
    if (row.clinicKey !== clinicKey || !HEX_64.test(clinicKey) || !HEX_128.test(row.signature) || !HEX_64.test(row.endpointId))
        return false;
    if (row.kind !== 'join' && row.kind !== 'retire')
        return false;
    if (typeof row.deviceId !== 'string' || row.deviceId === '' || typeof row.id !== 'string' || row.id === '')
        return false;
    try {
        return verifySignature(hexToBytes(row.signature), message(row, clinicKey, context), hexToBytes(clinicKey));
    }
    catch {
        return false;
    }
}
/**
 * The roster: every computer that joined, with the endpoint of its latest join (by id) and when it
 * was retired, if it was (the earliest retire). Rows not signed with this clinic's key are left
 * out. A retire with no join yet held is kept, so the join that arrives later stays retired.
 */
export function foldRoster(rows, clinicKey, context = CONTEXT) {
    const joins = new Map();
    const retired = new Map();
    for (const row of rows) {
        if (!verifyRosterRow(row, clinicKey, context))
            continue;
        if (row.kind === 'join') {
            const held = joins.get(row.deviceId);
            if (held === undefined || held.id < row.id)
                joins.set(row.deviceId, row);
        }
        else {
            const held = retired.get(row.deviceId);
            if (held === undefined || row.at < held)
                retired.set(row.deviceId, row.at);
        }
    }
    return [...joins.values()]
        .map((join) => ({ deviceId: join.deviceId, endpointId: join.endpointId, joinedAt: join.at, retiredAt: retired.get(join.deviceId) ?? null }))
        .sort((a, b) => (a.joinedAt === b.joinedAt ? (a.deviceId < b.deviceId ? -1 : 1) : a.joinedAt < b.joinedAt ? -1 : 1));
}
/** Whether a device has a row on the roster at all, joined or retired. */
export function onRosterAtAll(rows, clinicKey, deviceId) {
    return rows.some((row) => row.deviceId === deviceId && verifyRosterRow(row, clinicKey));
}
/** The endpoints a desk speaks to: every computer joined and not retired (`Desk::set_roster`). */
export function activeEndpoints(members) {
    return [...new Set(members.filter((member) => member.retiredAt === null).map((member) => member.endpointId))].sort();
}
