/**
 * The bridge's actor loop: {@link runOnce} takes what waits and what has arrived, translates it
 * with a codec and deposits the rows, holding back what cannot be written yet.
 * @module
 */
import { originOfDraft } from './codec.js';
/** How many days an item may wait before it is refused, when `deferForDays` is not set. */
export const DEFER_FOR_DAYS = 30;
/**
 * Runs the loop once over the deferred items and what has newly arrived, settles each, and
 * returns the counts. An item under the same key in both is taken once, as it newly arrived.
 */
export async function runOnce(options) {
    const { inbox, codec, outbox, state } = options;
    const report = { written: 0, rows: 0, duplicate: 0, deferred: 0, refused: 0 };
    const items = new Map();
    for (const item of (await state.deferred()))
        items.set(item.key, item);
    for (const item of await inbox.take())
        items.set(item.key, item);
    const now = (options.now ?? Date.now)();
    const waitLimit = (options.deferForDays ?? DEFER_FOR_DAYS) * 86_400_000;
    const settle = async (item, outcome, reason, subject) => {
        if (outcome === 'deferred' && now - Date.parse(item.receivedAt) > waitLimit) {
            return settle(item, 'refused', `waited more than ${options.deferForDays ?? DEFER_FOR_DAYS} days: ${reason ?? ''}`);
        }
        if (outcome === 'deferred')
            await state.defer(item, reason ?? '', subject);
        else
            await state.undefer(item.key);
        report[outcome === 'written' ? 'written' : outcome] += 1;
        await inbox.settle?.(item, outcome, reason);
    };
    for (const item of items.values()) {
        let decoded;
        try {
            decoded = codec.decode(item);
        }
        catch {
            await settle(item, 'refused', 'the codec could not read it');
            continue;
        }
        if (decoded.outcome === 'refuse') {
            await settle(item, 'refused', decoded.reason);
            continue;
        }
        if (decoded.outcome === 'defer') {
            await settle(item, 'deferred', decoded.reason, decoded.subject);
            continue;
        }
        const patient = await state.patientOf(decoded.subject);
        if (patient === undefined) {
            await settle(item, 'deferred', 'no paired patient for that subject yet', decoded.subject);
            continue;
        }
        const fresh = [];
        for (const draft of decoded.rows) {
            const origin = originOfDraft(draft);
            if (origin === null || (await state.rowsFor(origin)) === undefined)
                fresh.push(draft);
        }
        if (fresh.length === 0) {
            await settle(item, 'duplicate');
            continue;
        }
        let rows;
        try {
            rows = await outbox.deliver(patient, fresh);
        }
        catch {
            // One patient's mailbox failing holds back that patient's item and nobody else's.
            await settle(item, 'deferred', 'outbox delivery failed', decoded.subject);
            continue;
        }
        for (const [index, row] of rows.entries()) {
            const origin = originOfDraft(fresh[index]);
            if (origin !== null)
                await state.remember(origin, [row.id], patient);
        }
        report.rows += rows.length;
        await settle(item, 'written');
    }
    return report;
}
