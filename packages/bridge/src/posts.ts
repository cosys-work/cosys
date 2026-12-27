/**
 * Posts a bridge writes to the patients paired with it, one row for each of them (ADR-24 §2).
 *
 * @module
 */
import { bytesToHex } from '@cosys/crypto';
import type { DeviceIdentity } from '@cosys/peer';
import { createPost } from '@cosys/posts/create';
import type { PostLookup } from '@cosys/posts/gate';

import type { Outbox } from './outbox.ts';
import type { BridgeState } from './state.ts';

/**
 * **A lab's or a gym's posts, through its bridge** (ADR-24 §2 as amended 2026-10-22: "Clinics, gym,
 * labs, doctors etc can also post once they are in a patient's trust circle"; PLAN S4). The bridge
 * is the unit each patient paired with, so a post it writes reaches her feed as any member of her
 * circle's does: a `public:post` whose author is the bridge's key, delivered by the outbox that
 * carries its results, and landed on her phone only from that author (`postArrivalRefusal`).
 *
 * **One row per patient, each addressed to her alone.** A post's audience travels with it, so one
 * post to every patient would tell each of them who else the lab serves.
 *
 * Words only: a bridge's post carries no file, so the posts gate is asked about none.
 */
const NO_FILES: PostLookup = { kindOf: () => undefined, kindsCarrying: () => [] };

export interface PostReport {
  /** Patients the post was deposited for. */
  readonly posted: number;
  /** Patients whose deposit failed (no directory record, a refused deposit), to try again. */
  readonly failed: readonly string[];
}

/**
 * Writes `text` as a post to each patient paired with this bridge (`state.patients()`), or to
 * `only` when given, and deposits each through the outbox.
 */
export async function postToPatients(options: {
  readonly identity: DeviceIdentity;
  readonly outbox: Pick<Outbox, 'deliverRows'>;
  readonly state: Pick<BridgeState, 'patients'>;
  readonly text: string;
  readonly only?: readonly string[];
  readonly now?: () => Date;
}): Promise<PostReport> {
  const text = options.text.trim();
  if (text === '') return { posted: 0, failed: [] };
  const author = {
    key: bytesToHex(options.identity.publicKey),
    deviceId: options.identity.deviceId,
  };
  const now = options.now ?? (() => new Date());
  const patients = options.only ?? (await options.state.patients());
  let posted = 0;
  const failed: string[] = [];
  for (const patient of patients) {
    const row = createPost(author, { audience: [patient], text }, NO_FILES, now().getTime());
    try {
      await options.outbox.deliverRows(patient, [row]);
      posted += 1;
    } catch {
      failed.push(patient);
    }
  }
  return { posted, failed };
}
