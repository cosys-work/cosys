import { verifyAssertion } from './assertions.js';
const about = (payload, kind, to) => payload.assertion.refs.some((ref) => ref.role === 'subject' && ref.kind === kind && ref.to === to);
/** Whether `act` counts, and as whose. */
export function mayAct(act, context) {
    const { at, directory } = context;
    const verified = [];
    for (const row of context.assertions) {
        const result = verifyAssertion(row, { receiver: '', clinics: [], directory, now: at });
        if ('refused' in result)
            continue;
        // `verifyAssertion` allows a day for a clock that runs ahead. At a cut, a claim has begun or not.
        if (Date.parse(result.payload.assertion.validFrom) > at)
            continue;
        verified.push({ id: row.id, payload: result.payload });
    }
    const standing = verified.filter(({ id, payload }) => !verified.some((other) => other.payload.assertion.claim === 'revoked' &&
        other.payload.signer === payload.signer &&
        about(other.payload, 'entry', id)));
    const vetted = (key) => standing.some(({ payload }) => payload.assertion.claim === 'vetted_by' && about(payload, 'key', key));
    if (vetted(act.key))
        return context.holdsRole(act.key) ? { as: 'person' } : { refused: 'no_role' };
    if (act.grant === undefined)
        return { refused: 'not_vetted' };
    const grant = standing.find(({ id, payload }) => id === act.grant &&
        payload.assertion.claim === 'agent_for' &&
        about(payload, 'key', act.key));
    if (grant === undefined)
        return { refused: 'no_grant' };
    if (act.reserved)
        return { refused: 'reserved' };
    const { signer, assertion } = grant.payload;
    if (!vetted(signer) || !context.holdsRole(signer))
        return { refused: 'signer_may_not' };
    if (!(assertion.areas ?? []).includes(act.area))
        return { refused: 'area' };
    return { as: 'agent', for: signer, grant: grant.id };
}
