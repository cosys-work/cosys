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

import { BACKUP_DAYS } from '../kernel/backup.ts';
import { kind, type Kind, type Schema } from '../kernel/kinds.ts';
import type { Draft, SealedLog } from '../kernel/sealed.ts';

export const ERASURE_RECEIPT = 'erasure-receipt@1';
export const ANSWERS = 'answers';
export const ERASED = 'erased';
export const REMAINS = 'remains';

/** What the body of a receipt says. */
export interface Receipt {
  /** `partial` when something `remains`. */
  readonly outcome: 'complete' | 'partial';
  /** For how many days after its stamp a backup of this holder may still have what was erased. */
  readonly backupDays: number;
}

const Body: Schema<Receipt> = {
  '~standard': {
    version: 1,
    vendor: 'penlog',
    validate: (x) => {
      const { outcome, backupDays } = (x ?? {}) as Partial<Receipt>;
      if (outcome !== 'complete' && outcome !== 'partial')
        return { issues: [{ message: 'an outcome is complete or partial', path: ['outcome'] }] };
      if (!Number.isSafeInteger(backupDays) || (backupDays as number) < 0)
        return { issues: [{ message: 'days are a whole number', path: ['backupDays'] }] };
      return { value: { outcome, backupDays: backupDays as number } };
    },
  },
};

/** The kind of a receipt. Give it to `kindsOf` with the app's own. */
export const ErasureReceipt: Kind<Receipt, Receipt, undefined> = kind(ERASURE_RECEIPT, {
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
export async function receiptOf(
  log: Pick<SealedLog, 'erasure'>,
  ids: readonly string[],
  by: {
    readonly stamp: number;
    /** The id of the request. */
    readonly answers: string;
    /** `backup.days` of the backup that this holder keeps, and 0 for one that keeps none. 31 when left out. */
    readonly backupDays?: number;
  },
): Promise<Draft> {
  const { erased, remains } = await log.erasure(ids);
  if (erased.length === 0) throw new PenError('none of these records is erased here');
  const to = (role: string, ids: readonly string[]) => ids.map((target) => ({ role, target }));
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
