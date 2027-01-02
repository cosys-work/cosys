/**
 * What a holder says once it has erased something. A receipt is **an attestation and no proof**: the
 * holder signs that the keys of these records are destroyed here, what is left that was made from them, and how many days a
 * backup may still have them. Nobody can tell from it that no other copy was kept, so never show it as proof.
 *
 * It is written open, since it names ids and no content, and has to be read by whoever asked.
 *
 * | role | points at |
 * | --- | --- |
 * | `answers` | the request it answers |
 * | `erased` | a record whose key was destroyed here |
 * | `remains` | a record that was asked for and is not erased, or that was made from one and still says something of it |
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { BACKUP_DAYS } from '../kernel/backup.js';
import { kind } from '../kernel/kinds.js';
export const ERASURE_RECEIPT = 'erasure-receipt@1';
export const ANSWERS = 'answers';
export const ERASED = 'erased';
export const REMAINS = 'remains';
const Body = {
    '~standard': {
        version: 1,
        vendor: 'penlog',
        validate: (x) => {
            const { outcome, backupDays } = (x ?? {});
            if (outcome !== 'complete' && outcome !== 'partial')
                return { issues: [{ message: 'an outcome is complete or partial', path: ['outcome'] }] };
            if (!Number.isSafeInteger(backupDays) || backupDays < 0)
                return { issues: [{ message: 'days are a whole number', path: ['backupDays'] }] };
            return { value: { outcome, backupDays: backupDays } };
        },
    },
};
/** The kind of a receipt. Give it to `kindsOf` with the app's own. */
export const ErasureReceipt = kind(ERASURE_RECEIPT, {
    body: Body,
    plain: true,
    describes: {
        type: 'object',
        properties: {
            outcome: { enum: ['complete', 'partial'] },
            backupDays: { type: 'integer', minimum: 0 },
        },
        required: ['outcome', 'backupDays'],
        additionalProperties: false,
    },
    samples: [{ outcome: 'complete', backupDays: 31 }, { outcome: 'erased', backupDays: 31 }, {}],
});
/**
 * The receipt for a request to erase these records, to append once they were redacted. The log is asked what became of each, so
 * that a receipt says only what holds here. It throws when none of them is erased.
 */
export async function receiptOf(log, ids, by) {
    const { erased, remains } = await log.erasure(ids);
    if (erased.length === 0)
        throw new PenError('none of these records is erased here');
    const to = (role, ids) => ids.map((target) => ({ role, target }));
    return ErasureReceipt.draft({
        entity: by.answers,
        stamp: by.stamp,
        refs: [...to(ANSWERS, [by.answers]), ...to(ERASED, erased), ...to(REMAINS, remains)],
        body: {
            outcome: remains.length === 0 ? 'complete' : 'partial',
            backupDays: by.backupDays ?? BACKUP_DAYS,
        },
    });
}
