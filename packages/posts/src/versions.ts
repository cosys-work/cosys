/**
 * The versions of a post's payload, and the migrations between them (ADR-24 §7, ADR-02 §4).
 *
 * @module
 */
import { registerMigration, type MigrationPair, type Payload } from '@cosys/record/versions';

/**
 * **A post's version 2: replies off** (ADR-24 §7's owed setting, the first pair through ADR-02 §4 as
 * amended 2026-11-04; PLAN M30-5). Version 2 is version 1 with `v: 2`, and may carry
 * `replies: 'off'`. The upgrade marks a version 1 post as version 2 with replies on, as it always
 * had them; the downgrade drops both fields, so a phone not yet updated reads the post, and loses
 * only that replies were off. The author's own phone still refuses a reply to it on arrival
 * (`postArrivalRefusal`), so turning replies off holds whoever reads the downgraded copy.
 */
export const POST_V2: MigrationPair = {
  kind: 'public:post',
  to: 2,
  upgrade: (older) => ({ ...older, v: 2 }),
  downgrade: (newer) => {
    const {
      v: _v,
      replies: _replies,
      ...older
    } = newer as Payload & { v?: unknown; replies?: unknown };
    return older;
  },
  /**
   * A post an older phone writes over a version 2 post keeps the replies setting it could not see
   * (ADR-37 §12 as amended 2026-11-28, rule L2): the older writer never chose replies on.
   */
  restore: (written, over) => ({
    ...written,
    v: 2,
    ...((over as { replies?: unknown }).replies === undefined
      ? {}
      : { replies: (over as { replies?: unknown }).replies }),
  }),
  loses: ['replies: off (a version 1 phone shows the post with replies on)'],
};

registerMigration(POST_V2);

/** Whether a post takes replies: every post does, unless its version 2 payload turns them off. */
export function repliesOpen(payload: Payload): boolean {
  return payload.replies !== 'off';
}
