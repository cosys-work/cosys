import { reaches } from './audience.js';
import { postGateProblems } from './gate.js';
import { isPostKind } from './kinds.js';
import { authorOf, collaboratorsOf, parsePostPayload } from './schema.js';
/**
 * Why a row that arrived from `context.sender` may not land here, or `null` when it may. The
 * checks run in the order `PostArrivalRefusal` lists them, and the first refusal found is returned.
 */
export function postArrivalRefusal(row, context) {
    if (!isPostKind(row.kind))
        return 'shape';
    const payload = parsePostPayload(row.kind, row.payload);
    if (payload === null)
        return 'shape';
    const writer = authorOf(payload) === context.sender ||
        (row.kind === 'public:post' && collaboratorsOf(payload).includes(context.sender));
    if (!writer)
        return 'not_from_author';
    if (!reaches(payload, context.self, context.cohorts))
        return 'not_for_this_account';
    // A reply to a post that turned replies off does not land, whoever wrote it (PLAN M30-5).
    if (row.kind === 'public:post' && context.repliesClosed !== undefined)
        for (const ref of payload.refs)
            if (ref.role === 'reply_to' && context.repliesClosed(ref.to))
                return 'replies_off';
    return postGateProblems(row, context.attachments ?? [], context.lookup)[0] ?? null;
}
