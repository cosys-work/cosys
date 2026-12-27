/**
 * The bridge's outbox: signs `bridge:` row drafts under the bridge key and deposits them, sealed,
 * into one patient's mailbox.
 * @module
 */
import { ulid } from '@cosys/crypto/ulid';
import { MAX_BATCH_BYTES, MESSAGE_TYPE, sealForMailbox, signBridgeRow, wireRowBytes, } from '@cosys/peer';
// The bridge holds the rows it writes: it is the process that decided to (`bridge-kinds.ts`).
import '@cosys/record/bridge-kinds';
/** The most rows one batch carries (`batchBodySchema`). */
const BATCH_MAX = 512;
/**
 * Creates an outbox. Each delivery signs every draft under the bridge key, splits the rows into
 * batches of at most 512 rows and `MAX_BATCH_BYTES`, seals them to the patient's mailbox address and deposits one frame.
 * No drafts means no deposit; a failed address lookup or deposit rejects.
 */
export function createOutbox(options) {
    const now = options.now ?? (() => new Date());
    const signer = { bridgeSeed: options.identity.secretKey, instance: options.instance };
    return {
        async deliver(patient, drafts) {
            if (drafts.length === 0)
                return [];
            const at = now();
            const rows = drafts.map((draft) => signBridgeRow({
                id: ulid(at.getTime()),
                kind: draft.kind,
                deviceId: options.identity.deviceId,
                occurredAt: draft.occurredAt,
                recordedAt: at.toISOString(),
            }, patient, draft.body, signer));
            await deposit(patient, rows, at);
            return rows;
        },
        async deliverRows(patient, rows) {
            if (rows.length === 0)
                return [];
            await deposit(patient, rows, now());
            return rows;
        },
    };
    async function deposit(patient, rows, at) {
        const messages = [];
        let held = [];
        let heldBytes = 0;
        const flush = () => {
            if (held.length === 0)
                return;
            messages.push({
                type: MESSAGE_TYPE.batch,
                body: { deviceId: options.identity.deviceId, after: null, rows: held },
            });
            held = [];
            heldBytes = 0;
        };
        for (const row of rows) {
            const size = wireRowBytes(row);
            if (held.length >= BATCH_MAX || heldBytes + size > MAX_BATCH_BYTES)
                flush();
            held.push(row);
            heldBytes += size;
        }
        flush();
        messages.push({ type: MESSAGE_TYPE.done });
        const address = await options.addressOf(patient);
        const parts = [];
        for await (const part of sealForMailbox(options.identity, address, iterate(messages), `bridge-${at.getTime()}`)) {
            parts.push(part);
        }
        await options.depositTo(patient).deposit(concat(parts));
    }
}
async function* iterate(items) {
    yield* items;
}
function concat(parts) {
    const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}
