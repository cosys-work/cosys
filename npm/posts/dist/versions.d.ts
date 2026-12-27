/**
 * The versions of a post's payload, and the migrations between them (ADR-24 §7, ADR-02 §4).
 *
 * @module
 */
import { type MigrationPair, type Payload } from '@cosys/record/versions';
/**
 * **A post's version 2: replies off** (ADR-24 §7's owed setting, the first pair through ADR-02 §4 as
 * amended 2026-11-04; PLAN M30-5). Version 2 is version 1 with `v: 2`, and may carry
 * `replies: 'off'`. The upgrade marks a version 1 post as version 2 with replies on, as it always
 * had them; the downgrade drops both fields, so a phone not yet updated reads the post, and loses
 * only that replies were off. The author's own phone still refuses a reply to it on arrival
 * (`postArrivalRefusal`), so turning replies off holds whoever reads the downgraded copy.
 */
export declare const POST_V2: MigrationPair;
/** Whether a post takes replies: every post does, unless its version 2 payload turns them off. */
export declare function repliesOpen(payload: Payload): boolean;
