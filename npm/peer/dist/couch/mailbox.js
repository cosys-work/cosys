import { CouchClient } from './client.js';
import { bytesToHex, fromBase64, toBase64 } from '../deps.js';
import { environment } from '../environment.js';
import { pairName } from './pair.js';
import { frameDigest } from '../mailbox-stamp.js';
import { withoutTrailingSlashes } from '../server-url.js';
/**
 * A mailbox database's name.
 *
 * ADR-15 §Spike verification: CouchDB database names match `^[a-z][a-z0-9_$()+/-]*$`, so there
 * is no uppercase and therefore no base64. A key is addressed in lowercase hex or not at all,
 * and a base64 name is refused by the server with a 400 rather than silently mangled. The pair
 * form is 133 characters, which CouchDB accepts (ADR-16 §Spike).
 */
export function mailboxDatabaseName(recipientKey, scope) {
    const recipient = bytesToHex(recipientKey);
    if (scope.kind === 'group') {
        if (!/^[0-9a-f]{1,32}$/.test(scope.groupId)) {
            throw new TypeError('a group id is lowercase hex, because a database name is');
        }
        return `mbx-${recipient}-g${scope.groupId}`;
    }
    return `mbx-${recipient}-${pairName(scope.pass)}`;
}
const MAX_DEPOSIT_BASE64 = 131_072;
/** The largest sealed blob `deposit` accepts, in raw bytes: what base64 of the cap decodes to. */
export const MAX_DEPOSIT_BYTES = (MAX_DEPOSIT_BASE64 / 4) * 3;
/** A refusal that says the mailbox is not there, from the service or from CouchDB. */
function isNotFound(error) {
    return (typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        error.status === 404);
}
/**
 * A `Mailbox` over one CouchDB database, the one `mailboxDatabaseName` names. A mailbox nobody has
 * deposited into yet reads as empty. A deposit needs `fromKey`, and throws without it, when it is
 * over `MAX_DEPOSIT_BYTES`, or when the server refuses it.
 */
export function createCouchMailbox(options) {
    const database = `${withoutTrailingSlashes(options.server)}/${mailboxDatabaseName(options.recipientKey, options.scope)}`;
    const client = new CouchClient({ ...options, database });
    const from = options.fromKey === undefined ? undefined : bytesToHex(options.fromKey);
    const readFrames = (rows) => {
        const items = [];
        for (const row of rows) {
            if (row.deleted || row.doc === null)
                continue;
            if (row.id.startsWith('_design/'))
                continue;
            const doc = row.doc;
            if (typeof doc.frame !== 'string' || typeof doc.from !== 'string')
                continue;
            if (doc.frame.length > MAX_DEPOSIT_BASE64)
                continue;
            let blob;
            try {
                blob = fromBase64(doc.frame);
            }
            catch {
                // A frame that is not base64 was not written by a TApp device. It is left in place
                // rather than purged: this client does not delete what it cannot account for.
                continue;
            }
            items.push({
                receipt: { id: row.id, rev: row.rev },
                blob,
                from: doc.from,
                ...(doc.stamp === undefined ? {} : { stamp: doc.stamp }),
            });
        }
        return items;
    };
    /**
     * Reads the queue from the beginning, every time.
     *
     * The first version of this kept a `_local/` checkpoint and resumed from it, which is what a
     * replicator does — and it lost mail. The checkpoint advances when frames are *read*, but a
     * frame is only safe once it has been *applied* on the device, and the gap between those two
     * is exactly where a flat battery lives. A phone that died in that gap came back, resumed
     * from the checkpoint, and never saw the frames again.
     *
     * So there is no checkpoint on this path. A mailbox is a queue that is purged as it is
     * drained, so scanning it from the start reads only what is still owed — and if that is ever
     * expensive, the purge is broken and that is the thing to fix. `waitForMail` still passes a
     * `since` to the long poll, but it holds it in memory for the life of one wait, where losing
     * it costs nothing.
     */
    const drain = async (options_) => {
        let changes;
        try {
            changes = await client.changes({
                since: options_.since ?? '0',
                includeDocs: true,
                ...(options_.limit === undefined ? {} : { limit: options_.limit }),
                ...(options_.longpoll === true ? { longpoll: true } : {}),
                ...(options_.timeoutMs === undefined ? {} : { timeoutMs: options_.timeoutMs }),
            });
        }
        catch (error) {
            // A mailbox nobody has deposited into yet does not exist, and the service no longer
            // makes one just to be read (ADR-15 §3, 2026-10-20). Its 404, or CouchDB's for a
            // database removed since, is an empty queue rather than a failed sync.
            if (isNotFound(error))
                return { items: [], lastSeq: options_.since ?? '0' };
            throw error;
        }
        return { items: readFrames(changes.results), lastSeq: changes.lastSeq };
    };
    return {
        async deposit(blob) {
            if (from === undefined) {
                throw new Error('a deposit names its sender: construct the mailbox with fromKey');
            }
            const frame = toBase64(blob);
            if (frame.length > MAX_DEPOSIT_BASE64) {
                throw new Error(`a deposit is bounded at ${MAX_DEPOSIT_BYTES} bytes; this one is ${blob.length}`);
            }
            const stamp = options.stamp === undefined
                ? null
                : await options.stamp(frameDigest(blob)).catch(() => null);
            const [result] = await client.bulkDocs([
                {
                    from,
                    frame,
                    at: new Date(environment().now()).toISOString(),
                    ...(stamp === null || stamp === undefined ? {} : { stamp }),
                },
            ]);
            if (result?.error !== undefined) {
                // The server is the authority on the allowlist (ADR-15 §2). A refusal here is the
                // design working, not a bug to retry around.
                throw new Error(`the mailbox refused the deposit: ${result.error}`);
            }
        },
        async collect(collectOptions) {
            const { items } = await drain({
                ...(collectOptions?.limit === undefined ? {} : { limit: collectOptions.limit }),
            });
            return items;
        },
        async waitForMail(waitOptions) {
            // Anything already waiting is mail; only an empty queue is worth holding a socket for.
            const first = await drain({});
            if (first.items.length > 0)
                return first.items;
            const woken = await drain({
                longpoll: true,
                since: first.lastSeq,
                ...(waitOptions?.timeoutMs === undefined ? {} : { timeoutMs: waitOptions.timeoutMs }),
            });
            return woken.items;
        },
        async purgeCollected(receipts) {
            if (receipts.length === 0)
                return;
            if (options.purge !== undefined) {
                await options.purge(receipts);
                return;
            }
            const revisions = {};
            for (const receipt of receipts)
                revisions[receipt.id] = [receipt.rev];
            await client.purge(revisions);
        },
    };
}
