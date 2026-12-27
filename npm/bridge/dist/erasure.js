/**
 * Erasure requests to a bridge: {@link answerErasures} drops what the bridge holds for the
 * patient who asked and answers with a signed receipt.
 * @module
 */
import { bytesToHex } from '@cosys/crypto';
import { erasureRequestDigest, readErasureRequest, } from '@cosys/peer';
/**
 * Answers each erasure request in `options.rows` that names this bridge: forgets everything held
 * for the requester, deposits a `bridge:receipt` listing the row ids dropped, and records the
 * request as answered.
 */
export async function answerErasures(options) {
    const bridgeKey = bytesToHex(options.identity.publicKey);
    const now = options.now ?? (() => new Date());
    const report = { answered: 0, ignored: 0 };
    for (const row of options.rows) {
        if (row.kind !== 'erasure_request')
            continue;
        const asked = readErasureRequest(row);
        if (asked === null || asked.peer !== bridgeKey) {
            report.ignored += 1;
            continue;
        }
        if (await options.state.answered(row.id))
            continue;
        const dropped = await options.state.forget(asked.requester, row.id);
        const at = now();
        await options.outbox.deliver(asked.requester, [
            {
                kind: 'bridge:receipt',
                occurredAt: at.toISOString(),
                body: {
                    refs: [{ role: 'request', to: row.id, kind: 'entry' }],
                    requestHash: erasureRequestDigest(row),
                    purgedAt: at.toISOString(),
                    purged: [...dropped.rowIds],
                    backups: { retentionDays: options.backupWindowDays },
                    foreignKeeps: options.foreignKeeps,
                },
            },
        ]);
        await options.state.markAnswered(row.id);
        report.answered += 1;
    }
    return report;
}
