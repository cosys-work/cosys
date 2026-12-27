import { authorOf, citesOf, parsePostPayload } from './schema.js';
/**
 * The votes on `post` among `votes`, as `me` reads them. Rows that are not votes on `post` are
 * skipped, and each voter counts once, by their vote with the latest id.
 */
export function tallyOf(post, votes, me) {
    const latest = new Map();
    for (const row of votes) {
        if (row.kind !== 'public:vote')
            continue;
        const payload = parsePostPayload('public:vote', row.payload);
        if (payload === null || !citesOf(payload).includes(post))
            continue;
        const voter = authorOf(payload);
        const seen = latest.get(voter);
        if (seen === undefined || row.id > seen.id)
            latest.set(voter, { id: row.id, vote: payload.vote });
    }
    let up = 0;
    let down = 0;
    for (const { vote } of latest.values()) {
        if (vote === 'up')
            up += 1;
        else
            down += 1;
    }
    return { up, down, mine: latest.get(me)?.vote ?? null };
}
