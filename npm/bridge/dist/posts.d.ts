import type { DeviceIdentity } from '@cosys/peer';
import type { Outbox } from './outbox.js';
import type { BridgeState } from './state.js';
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
export declare function postToPatients(options: {
    readonly identity: DeviceIdentity;
    readonly outbox: Pick<Outbox, 'deliverRows'>;
    readonly state: Pick<BridgeState, 'patients'>;
    readonly text: string;
    readonly only?: readonly string[];
    readonly now?: () => Date;
}): Promise<PostReport>;
