import { isPostKind, isPublicKind } from './kinds.js';
import { citesOf, parsePostPayload } from './schema.js';
/** Why `row` may not be written or sent, with `attachments` the sha256 of each one it carries; empty when it may. */
export function postGateProblems(row, attachments, lookup) {
    if (!isPostKind(row.kind))
        return ['shape'];
    const payload = parsePostPayload(row.kind, row.payload);
    if (payload === null)
        return ['shape'];
    // Only the words go outside the circle (founder, 2026-10-24), so an outward row carries no
    // file, and it is about a post and nothing else.
    if (row.kind === 'public:outward') {
        if (attachments.length > 0)
            return ['shape'];
        const subject = payload.refs.find((ref) => ref.role === 'subject');
        if (subject !== undefined && lookup.kindOf(subject.to) !== undefined && lookup.kindOf(subject.to) !== 'public:post') {
            return ['shape'];
        }
    }
    // A profile carries its picture and nothing else (ADR-25 §3): one file when it names one, none
    // when it does not, and it cites no row.
    if (row.kind === 'public:profile' && 'name' in payload) {
        if (attachments.length > (payload.picture === undefined ? 0 : 1))
            return ['shape'];
    }
    const problems = new Set();
    for (const cited of citesOf(payload)) {
        const kind = lookup.kindOf(cited);
        if (kind === undefined)
            problems.add('cites_unheld');
        else if (!isPublicKind(kind))
            problems.add('cites_non_public');
    }
    // A file passes when every row outside the modality that carries it is of a kind the host
    // says may be posted from (a meal's photograph, in TApp); one other carrier refuses it.
    for (const sha256 of attachments) {
        const carriers = lookup.kindsCarrying(sha256).filter((kind) => !isPublicKind(kind));
        if (carriers.some((kind) => lookup.postableCarrier?.(kind) !== true))
            problems.add('attachment_non_public');
    }
    return [...problems];
}
