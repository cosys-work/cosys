import { bytesToHex, concatBytes, rowIdSchema, sha256 } from './deps.js';
/** The spike's store: the same semantics, in Maps, so the session can be tested without a DB. */
export function createMemoryStore(rows = []) {
    const store = new Map();
    const blobs = new Map();
    const meta = new Map();
    for (const row of rows)
        store.set(row.id, row);
    const byDevice = (deviceId) => [...store.values()]
        .filter((row) => row.deviceId === deviceId)
        .sort((a, b) => (a.id < b.id ? -1 : 1));
    return {
        rows: store,
        blobs,
        meta,
        async cursors() {
            const highest = new Map();
            for (const row of store.values()) {
                // Only a real id moves a cursor: anything else sorts past every real one as text.
                if (!rowIdSchema.safeParse(row.id).success)
                    continue;
                const current = highest.get(row.deviceId);
                if (current === undefined || row.id > current)
                    highest.set(row.deviceId, row.id);
            }
            return [...highest].map(([deviceId, lastUlid]) => ({ deviceId, lastUlid }));
        },
        async rowsSince(deviceId, after, limit) {
            return byDevice(deviceId)
                .filter((row) => after === null || row.id > after)
                .slice(0, limit);
        },
        async applyRows(incoming) {
            let skipped = 0;
            const newIds = [];
            for (const row of incoming) {
                if (store.has(row.id))
                    skipped += 1;
                else {
                    store.set(row.id, row);
                    newIds.push(row.id);
                }
            }
            return { inserted: newIds.length, skipped, newIds };
        },
        async attachmentsFor(entryIds) {
            const wanted = new Set(entryIds);
            return [...meta.values()].filter((item) => wanted.has(item.entryId));
        },
        async hasAttachment(digest) {
            return blobs.has(digest);
        },
        async *readAttachment(digest) {
            const bytes = blobs.get(digest);
            if (bytes === undefined)
                return;
            for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
                yield bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length));
            }
        },
        async countRows(predicate) {
            return [...store.values()].filter(predicate).length;
        },
        async removeRows(predicate) {
            const doomed = [...store.values()].filter(predicate);
            let attachments = 0;
            for (const row of doomed) {
                store.delete(row.id);
                for (const [id, item] of [...meta.entries()]) {
                    if (item.entryId !== row.id)
                        continue;
                    meta.delete(id);
                    // The bytes go too, and only when nothing else points at them.
                    const stillReferenced = [...meta.values()].some((other) => other.sha256 === item.sha256);
                    if (!stillReferenced)
                        blobs.delete(item.sha256);
                    attachments += 1;
                }
            }
            return { rows: doomed.length, attachments };
        },
        async putAttachment(item, chunks) {
            // Held whole, because this store is a Map; the contract it is tested against is a stream.
            const parts = [];
            for await (const chunk of chunks)
                parts.push(chunk.slice());
            const bytes = concatBytes(parts);
            // The name is the digest, so a truncated or tampered file cannot be committed under it.
            if (bytes.length !== item.byteSize)
                return false;
            if (bytesToHex(sha256(bytes)) !== item.sha256)
                return false;
            if (meta.has(item.id))
                return true;
            blobs.set(item.sha256, bytes);
            meta.set(item.id, item);
            return true;
        },
    };
}
/** Bytes already in memory as the stream `PeerStore.putAttachment` takes, in 32 KiB chunks. */
export async function* chunksOf(bytes, size = 32 * 1024) {
    for (let offset = 0; offset < bytes.length; offset += size)
        yield bytes.subarray(offset, offset + size);
}
