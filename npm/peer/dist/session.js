import { bytesToHex, concatBytes, createByteReader, sha256 as sha256Digest, STREAM_CHUNK_BYTES, ulid, x25519, } from './deps.js';
import { deriveSessionKeys, verifyHello, signHello, } from './identity.js';
import { MAX_STATEMENTS, MAX_WANTED_MODULES, MESSAGE_TYPE, MODULE_MAX_BYTES, ProtocolError, syncEntrySchema, } from './messages.js';
import { attachmentsTravel, companionsOf, projectsItself, readVersions, } from './deps.js';
import { honourRevocations, revokedPeer } from './revocation.js';
import { PeerStreamError } from './transport.js';
import { encodeHandshake, frameHandshake, fitsMessage, MAX_BATCH_BYTES, openMessages, packBatch, readHandshake, sealMessages, wireRowBytes, } from './wire.js';
import { environment } from './environment.js';
import { downgradeView } from './versions.js';
/**
 * One sync, end to end: greet, say how far you have got, send what the other side lacks.
 *
 * The shape is the one ADR-14 §3 predicted — *"the sync layer can be a few hundred lines on
 * either transport"* — and the reason it stays that size is that three hard problems were
 * already solved elsewhere and are not re-solved here:
 *
 * - **Conflicts** do not exist. ADR-02 §Backup: "two rows with the same ULID are the same row,
 *   and a ULID is not guessed twice." There is no merge function in this file.
 * - **Resume** is not state. `store.ts` explains why the cursor is `max(id)` per device log
 *   and therefore cannot drift; an interrupted session needs no repair, only a redial.
 * - **The container** is `.tappbak`'s (`wire.ts`), so authentication, chunking and truncation
 *   detection arrive already written and already tested.
 *
 * What is left is a handshake, two pumps and a projection — and the pumps are symmetric, so a
 * session does not have a client and a server, only an initiator who spoke first.
 */
/** Rows per read. `PAGE_ROWS` in the backup, and the same reasoning: a page is not a load. */
const BATCH_ROWS = 200;
/**
 * How long a session may go with nothing sent and nothing received before it is called
 * interrupted. A dropped connection already ends a session; a *silent* one did not. QUIC's
 * keepalives hold a connection open while both endpoints are alive, so a peer that accepted and
 * then stopped answering held the session, and with it the whole sync run, for as long as it
 * stayed silent: 52 minutes and longer on the Galaxy M16 in sitting 4 (2026-10-08). Idle, not
 * total, so a photograph that takes a while on a slow link is never cut short while its chunks
 * keep coming.
 */
export const SESSION_IDLE_MS = 60_000;
/**
 * Bytes per attachment message.
 *
 * A message is a sealed chunk and a chunk is at most 64 KiB (`wire.ts`), so this is half the
 * ceiling rather than all of it: a phone that is also holding a Tier 1 model has better uses
 * for the other half (ADR-05 §G).
 */
const ATTACHMENT_CHUNK_BYTES = 32 * 1024;
/** `cursorsBodySchema` refuses more than these, so no more is ever sent. */
const MAX_HAVE_ATTACHMENTS = 1024;
const MAX_HAVE_LOGS = 512;
/**
 * The opening message, cut to what the peer's schema and one message take. Both lists only save
 * sending things twice, so what is left off costs bytes: files first, then logs.
 */
function fitCursors(message) {
    let have = message.body.have.slice(0, MAX_HAVE_LOGS);
    let haveAttachments = message.body.haveAttachments.slice(0, MAX_HAVE_ATTACHMENTS);
    for (;;) {
        const cut = { ...message, body: { ...message.body, have, haveAttachments } };
        if (fitsMessage(cut) || (have.length === 0 && haveAttachments.length === 0))
            return cut;
        if (haveAttachments.length > 0)
            haveAttachments = haveAttachments.slice(0, Math.floor(haveAttachments.length * 0.75));
        else
            have = have.slice(0, Math.floor(have.length * 0.75));
    }
}
/** The most JSON one `statements` message carries, leaving room for its envelope. */
const STATEMENTS_MESSAGE_BYTES = 48 * 1024;
/**
 * A statement larger than this is not offered. A plugin's listing is a few hundred bytes; a form's
 * carries the form, forty fields in two languages at most (`@cosys/forms`), which fits.
 */
const STATEMENT_MAX_BYTES = 40 * 1024;
/** Admits rows written under these device ids and no others. */
export function admitDevices(deviceIds) {
    const known = new Set(deviceIds);
    return (row) => known.has(row.deviceId);
}
/**
 * Admits every row, whoever it says wrote it: for tests, and for a session between one person's own
 * devices.
 */
export const admitAny = () => true;
/** What a null view stands for: nothing leaves. */
const NOTHING = { name: 'none', attachments: false, project: () => null };
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    // A rejection that nobody has awaited yet is not an unhandled rejection here: the sending
    // pump always awaits it, and Node only complains if the turn ends with no handler attached.
    promise.catch(() => { });
    return { promise, resolve, reject };
}
/**
 * Runs one session over an already-dialled stream.
 *
 * Never throws for a network reason. A peer that hangs up mid-attachment, a handshake that
 * never arrives, a tunnel — all of them return `status: 'interrupted'` with what did land,
 * because at this layer they are the same event and the recovery for all of them is to dial
 * again later. It still throws for a protocol or cryptographic failure, which is a different
 * thing entirely: a peer that cannot be authenticated is not a peer having a bad signal.
 */
/** Rows in one batch of owed rows: the batch schema's cap. */
const MAX_OWED_BATCH_ROWS = 512;
export async function runSession(stream, options) {
    if (typeof options.admit !== 'function')
        throw new TypeError('runSession needs `admit`: whose rows this peer may bring');
    const guard = quietGuard(stream, options.idleMs ?? SESSION_IDLE_MS);
    try {
        return await runGuarded(guard.stream, options);
    }
    finally {
        guard.stop();
    }
}
/**
 * The stream, with a deadline on silence. Every send and every received chunk re-arms it; when
 * it expires the pending send or read fails with `PeerStreamError`, which the session reports as
 * `interrupted` (or, during the handshake, throws to a caller that falls back to the mailbox),
 * and the stream is closed underneath it.
 */
function quietGuard(stream, idleMs) {
    let timer;
    let fail = () => { };
    const tripped = new Promise((_resolve, reject) => {
        fail = reject;
    });
    // Nobody may be waiting when it trips; the next race still observes the rejection.
    tripped.catch(() => { });
    let stopped = false;
    const arm = () => {
        if (stopped)
            return;
        clearTimeout(timer);
        timer = setTimeout(() => {
            fail(new PeerStreamError('the peer went quiet'));
            void stream.close().catch(() => { });
        }, idleMs);
    };
    const guarded = (work) => Promise.race([work, tripped]);
    arm();
    return {
        stream: {
            remoteKey: stream.remoteKey,
            path: () => stream.path(),
            ...(stream.reach === undefined ? {} : { reach: stream.reach }),
            async send(bytes) {
                arm();
                await guarded(stream.send(bytes));
                arm();
            },
            finish: () => guarded(stream.finish()),
            receive() {
                const inner = stream.receive()[Symbol.asyncIterator]();
                return {
                    [Symbol.asyncIterator]() {
                        return {
                            async next() {
                                const result = await guarded(inner.next());
                                arm();
                                return result;
                            },
                            async return() {
                                return (await inner.return?.()) ?? { done: true, value: undefined };
                            },
                        };
                    },
                };
            },
            close: () => stream.close(),
        },
        stop() {
            stopped = true;
            clearTimeout(timer);
        },
    };
}
async function runGuarded(stream, options) {
    const now = options.now ?? (() => environment().now());
    const started = now();
    const batchRows = options.batchRows ?? BATCH_ROWS;
    const shares = options.view ?? NOTHING;
    const authors = options.authors && options.view !== null;
    const me = bytesToHex(options.identity.publicKey);
    const honours = (row) => options.honourRevocations ?? (!options.authors || (revokedPeer(row) ?? me) === me);
    const askWhole = new Set(options.askWhole ?? []);
    const tooLarge = [];
    const sent = { rows: 0, attachments: 0, bytes: 0 };
    const received = {
        rows: 0,
        inserted: 0,
        skipped: 0,
        rejected: 0,
        attachments: 0,
        bytes: 0,
        revoked: 0,
    };
    const catalogue = { statementsSent: 0, statementsKept: 0, modulesSent: 0, modulesKept: 0 };
    let firstMessageMs = null;
    let reason;
    let peerSaidDone = false;
    let weSaidDone = false;
    let peerHave = [];
    let peerView = null;
    let peerRelayOffer;
    const readThrough = new Map();
    const behind = new Map();
    const reader = createByteReader(stream.receive());
    // What this side told the peer it holds, exactly as sent, and what it committed during the
    // session. An attachment message for one of these digests arrives without bytes (below).
    let advertised = new Set();
    const committed = new Set();
    // Seeded from the app's CSPRNG (`expo-crypto`, via `deps.ts`). Unseeded, `@noble` reaches for
    // `globalThis.crypto`, which Hermes does not have: the first real sync on a Galaxy M16 threw
    // here while every Node test passed (2026-09-23).
    const ephemeral = x25519.keygen(environment().random(32));
    const nonceBase = environment().random(16);
    const mine = (sessionId) => ({
        identityKey: options.identity.publicKey,
        ephemeralKey: ephemeral.publicKey,
        nonceBase,
        signature: signHello(options.identity, sessionId, ephemeral.publicKey, nonceBase),
    });
    // The initiator names the session and speaks first; the responder answers under that name,
    // which is what binds the two halves into one transcript.
    let sessionId;
    let myHelloBytes;
    let peer;
    if (options.isInitiator) {
        sessionId = options.sessionId ?? ulid(environment().now());
        myHelloBytes = encodeHandshake({ sessionId, role: 'initiator', half: mine(sessionId) });
        await stream.send(frameHandshake(myHelloBytes));
        peer = await readHandshake(reader);
        if (peer.sessionId !== sessionId || peer.role !== 'responder') {
            throw new ProtocolError('the peer answered a different session');
        }
    }
    else {
        peer = await readHandshake(reader);
        if (peer.role !== 'initiator')
            throw new ProtocolError('both sides tried to initiate');
        sessionId = peer.sessionId;
        myHelloBytes = encodeHandshake({ sessionId, role: 'responder', half: mine(sessionId) });
        await stream.send(frameHandshake(myHelloBytes));
    }
    if (!verifyHello(sessionId, peer.half)) {
        throw new ProtocolError('the peer did not sign its own handshake');
    }
    // ADR-14 §2: identity is ours. The transport authenticated *a* key; this is the check that
    // it is the key the application knows the peer by, and not merely someone who can dial.
    if (stream.remoteKey.length === peer.half.identityKey.length &&
        !stream.remoteKey.every((byte, index) => peer.half.identityKey[index] === byte)) {
        throw new ProtocolError('the peer signed with an identity the transport did not present');
    }
    const keys = deriveSessionKeys({
        ephemeralSecret: ephemeral.secretKey,
        peerEphemeralKey: peer.half.ephemeralKey,
        initiatorHello: options.isInitiator ? myHelloBytes : peer.bytes,
        responderHello: options.isInitiator ? peer.bytes : myHelloBytes,
        isInitiator: options.isInitiator,
    });
    const handshakeMs = now() - started;
    const peerCursors = deferred();
    // The modules this side asks for, exactly as sent: a module message for any other digest is
    // read past and dropped.
    const wanted = new Set(options.catalogue === undefined
        ? []
        : [...new Set(await options.catalogue.wantedModules())].slice(0, MAX_WANTED_MODULES));
    /** How many rows of one log, up to and including `last`, the view shows under their own ids. */
    async function shownThrough(deviceId, last, view) {
        let shown = 0;
        let after = null;
        for (;;) {
            const rows = await options.store.rowsSince(deviceId, after, batchRows);
            for (const row of rows) {
                if (row.id > last)
                    return shown;
                if (view.project(row)?.id === row.id)
                    shown += 1;
            }
            if (rows.length < batchRows)
                return shown;
            after = rows[rows.length - 1].id;
        }
    }
    /** What we will say, in order. Blocks once on the peer's cursors, then streams. */
    async function* outgoing() {
        const greeting = fitCursors({
            type: MESSAGE_TYPE.cursors,
            body: {
                have: (await options.store.cursors()).filter((cursor) => !askWhole.has(cursor.deviceId)),
                wantAttachments: options.wantAttachments ?? true,
                haveAttachments: [...new Set(options.heldAttachments ?? [])],
                ...(options.catalogue === undefined ? {} : { catalogue: { wantModules: [...wanted] } }),
                // The payload versions this build reads, so the peer downgrades nothing it need not (M30-5).
                ...(Object.keys(readVersions()).length === 0
                    ? {}
                    : { payloadVersions: { ...readVersions() } }),
                ...(options.relayOffer === undefined ? {} : { relayOffer: options.relayOffer }),
            },
        });
        advertised = new Set(greeting.body.haveAttachments);
        yield greeting;
        const want = await peerCursors.promise;
        // What leaves goes as the payload versions the peer reads (PLAN M30-5).
        const view = downgradeView(shares, want.payloadVersions ?? {});
        const wantedFrom = new Map(want.have.map((cursor) => [cursor.deviceId, cursor.lastUlid]));
        const sentIds = [];
        let batches = 0;
        // ADR-15 §4's forwarding invariant, and the only place it can be enforced: a projection
        // narrows a row, and nothing narrows a row that should not have been selected at all.
        for (const cursor of authors ? await options.store.cursors() : []) {
            let after = lowerCursor(wantedFrom.get(cursor.deviceId) ?? null, options.sendFrom, cursor.deviceId);
            if (after !== null && options.countHeld !== false) {
                const before = await shownThrough(cursor.deviceId, after, view);
                if (before > 0) {
                    batches += 1;
                    yield {
                        type: MESSAGE_TYPE.batch,
                        body: { deviceId: cursor.deviceId, after, rows: [], view: shares.name, before },
                    };
                }
            }
            for (;;) {
                const rows = await options.store.rowsSince(cursor.deviceId, after, batchRows);
                if (rows.length === 0)
                    break;
                const batchStart = after;
                after = rows[rows.length - 1].id;
                readThrough.set(cursor.deviceId, after);
                // The projection happens here, before anything is sealed, and it is the only place a
                // row can be narrowed. There is no path from `store` to `stream` that misses it.
                const projected = [];
                for (const row of rows) {
                    const shown = view.project(row);
                    if (shown === null)
                        continue;
                    projected.push(shown);
                    // A row's attachments follow it only when it travels as itself: a retraction under a
                    // correction's id is news about the correction, and its photographs stay here. And
                    // only when the view says this row's files go (`attachmentsTravel`, 2026-10-30): a
                    // view with no answer for the row falls back to its own per-view rule.
                    if (projectsItself(shares, row) && attachmentsTravel(shares, row))
                        sentIds.push(row.id);
                }
                // A batch is one sealed chunk, so it is filled by bytes rather than by row count: a
                // hundred notes and a hundred readings are not the same size, and the row count that
                // fits one would overflow the other.
                let held = [];
                let heldBytes = 0;
                let heldAfter = batchStart;
                const flush = () => {
                    if (held.length === 0)
                        return [];
                    // The view's name travels with the rows, as it does in a mailbox deposit, so the
                    // receiving screens can tell "not shared" from "nothing yet" (ADR-18 §6). Beside them
                    // goes what the view puts there (a lab bridge's entry), once each.
                    const packed = packBatch({ deviceId: cursor.deviceId, after: heldAfter, rows: held, view: shares.name }, (rows) => companionsOf(shares, rows), options.besideEntries);
                    tooLarge.push(...packed.tooLarge);
                    heldAfter = held[held.length - 1].id;
                    sent.rows += held.length - packed.tooLarge.length;
                    batches += packed.messages.length;
                    held = [];
                    heldBytes = 0;
                    return packed.messages;
                };
                for (const row of projected) {
                    const size = wireRowBytes(row);
                    if (held.length > 0 && heldBytes + size > MAX_BATCH_BYTES) {
                        yield* flush();
                    }
                    held.push(row);
                    heldBytes += size;
                }
                yield* flush();
                if (rows.length < batchRows)
                    break;
            }
        }
        // What this side owes the peer (`owedRows`), in batches of its own, under the same byte cap.
        const owed = [...(options.owedRows ?? [])];
        const owedEntries = options.owedEntries ?? [];
        for (let start = 0; start < owed.length;) {
            const rows = [];
            let bytes = 0;
            while (start < owed.length && rows.length < MAX_OWED_BATCH_ROWS) {
                const size = wireRowBytes(owed[start]);
                if (rows.length > 0 && bytes + size > MAX_BATCH_BYTES)
                    break;
                rows.push(owed[start]);
                bytes += size;
                start += 1;
            }
            const packed = packBatch({ deviceId: options.identity.deviceId, after: null, rows }, () => owedEntries);
            tooLarge.push(...packed.tooLarge);
            sent.rows += rows.length - packed.tooLarge.length;
            yield* packed.messages;
        }
        // **One empty batch to say what the window is**, when nothing else would (ADR-18 §6). The
        // mailbox does this on its first deposit; a live session is cheap enough to do it every
        // time, and a receiver that already knows is told the same fact again.
        if (authors && batches === 0) {
            yield {
                type: MESSAGE_TYPE.batch,
                body: {
                    deviceId: options.identity.deviceId,
                    after: null,
                    rows: [],
                    view: shares.name,
                },
            };
        }
        if (want.wantAttachments) {
            const held = new Set(want.haveAttachments);
            // The caller asked the view about each offered file's row (`offerAttachments`), which a
            // view that answers per row is trusted to have had asked; a view that carries none and has
            // no per-row answer is offered nothing, whatever the caller passed.
            const offers = shares.attachments || shares.rowAttachments !== undefined;
            const offered = [
                ...(authors && offers ? (options.offerAttachments ?? []) : []),
                ...(options.ownAttachments ?? []),
            ];
            const queued = new Set();
            const announced = new Set();
            for (const item of [...(await options.store.attachmentsFor(sentIds)), ...offered]) {
                if (announced.has(item.id))
                    continue;
                announced.add(item.id);
                // **The digest names the bytes, not the attachment** (2026-10-16, the review of PR #121).
                // Two entries can carry the same file, and skipping the second because its bytes were
                // already there dropped its metadata too, so the peer never learned the entry had a file.
                // The metadata always goes; the bytes go once, and not at all to a peer that holds them.
                // The receiver reads the same two sets, so it knows when no bytes will follow.
                yield { type: MESSAGE_TYPE.attachment, body: item };
                if (held.has(item.sha256) || queued.has(item.sha256))
                    continue;
                queued.add(item.sha256);
                for await (const chunk of options.store.readAttachment(item.sha256)) {
                    // Re-cut whatever the store hands back: a store is free to read a file in the size
                    // that suits its disk, and the wire's size is not its business.
                    for (let offset = 0; offset < chunk.length; offset += ATTACHMENT_CHUNK_BYTES) {
                        yield {
                            type: MESSAGE_TYPE.chunk,
                            bytes: chunk.subarray(offset, Math.min(offset + ATTACHMENT_CHUNK_BYTES, chunk.length)),
                        };
                    }
                }
                sent.attachments += 1;
            }
        }
        if (options.catalogue !== undefined && want.catalogue !== undefined) {
            yield* catalogueMessages(options.catalogue, want.catalogue.wantModules);
        }
        weSaidDone = true;
        yield { type: MESSAGE_TYPE.done };
    }
    /** The catalogue's statements, packed by size, then each module the peer asked for and is here. */
    async function* catalogueMessages(port, wantModules) {
        let items = [];
        let bytes = 0;
        for (const item of await port.statements()) {
            const size = new TextEncoder().encode(JSON.stringify(item) ?? '').length;
            if (size === 0 || size > STATEMENT_MAX_BYTES)
                continue;
            if (items.length === MAX_STATEMENTS ||
                (items.length > 0 && bytes + size > STATEMENTS_MESSAGE_BYTES)) {
                catalogue.statementsSent += items.length;
                yield { type: MESSAGE_TYPE.statements, body: { items } };
                items = [];
                bytes = 0;
            }
            items.push(item);
            bytes += size;
        }
        if (items.length > 0) {
            catalogue.statementsSent += items.length;
            yield { type: MESSAGE_TYPE.statements, body: { items } };
        }
        for (const sha256 of new Set(wantModules)) {
            const module = await port.readModule(sha256);
            if (module === null || module.length === 0 || module.length > MODULE_MAX_BYTES)
                continue;
            if (bytesToHex(sha256Digest(module)) !== sha256)
                continue;
            yield { type: MESSAGE_TYPE.module, body: { sha256, byteSize: module.length } };
            for (let offset = 0; offset < module.length; offset += ATTACHMENT_CHUNK_BYTES) {
                yield {
                    type: MESSAGE_TYPE.chunk,
                    bytes: module.subarray(offset, Math.min(offset + ATTACHMENT_CHUNK_BYTES, module.length)),
                };
            }
            catalogue.modulesSent += 1;
        }
    }
    async function send() {
        for await (const frame of sealMessages(keys.send, nonceBase, keys.transcript, outgoing())) {
            sent.bytes += frame.length;
            await stream.send(frame);
        }
        // See `transport.ts`. The container's reader ends by checking that nothing follows the
        // final chunk, and only a half-close can answer that. Without this line both phones sit
        // holding the line, each having said everything it had to say.
        await stream.finish();
    }
    /**
     * An attachment whose bytes this store already holds under another attachment, filed under
     * its own id. Through `putAttachment`, so the digest is checked again and an id already held
     * is the no-op the store's contract makes it.
     */
    async function linkHeld(meta) {
        if (!(await options.store.hasAttachment(meta.sha256)))
            return false;
        return options.store.putAttachment(meta, options.store.readAttachment(meta.sha256));
    }
    /**
     * An attachment or a module being assembled. Nothing is committed until the digest matches. A
     * module nobody asked for is still read to its end, so the chunks after it are not taken for
     * something else, and then dropped.
     *
     * *2026-10-30 (ADR-03 rule 7, PLAN M26-3):* **an attachment is streamed, never assembled.** Its
     * chunks go to the store as they arrive, through a channel that holds one chunk and makes the
     * receive loop wait until the store has taken it, so a 20 MB photograph never sits here whole.
     * The store checks the digest at the end and keeps nothing on a mismatch; a session that ends
     * part way fails the channel, and the store drops what it had. A module (a plugin, bounded by
     * the catalogue) is still assembled.
     */
    let pending = null;
    /** Every byte of an attachment is here: the store checks them against its name. */
    async function commitPending(whole) {
        pending = null;
        whole.channel.end();
        if (await whole.put) {
            received.attachments += 1;
            committed.add(whole.meta.sha256);
        }
        else
            received.rejected += 1;
    }
    /** Ends an attachment that will get no more bytes, so its store call settles and keeps nothing. */
    async function abandonPending(why) {
        if (pending?.kind !== 'attachment')
            return;
        const { channel, put } = pending;
        pending = null;
        channel.fail(new Error(why));
        await put;
    }
    async function receive() {
        try {
            await receiveMessages();
        }
        finally {
            await abandonPending('the session ended part way through a file');
        }
    }
    // Each log's count is taken once: the first is before any of its rows arrive.
    const counted = new Set();
    async function receiveMessages() {
        for await (const message of openMessages(keys.receive, peer.half.nonceBase, keys.transcript, reader.rest())) {
            firstMessageMs ??= now() - started;
            switch (message.type) {
                case MESSAGE_TYPE.cursors:
                    peerHave = message.body.have;
                    peerRelayOffer = message.body.relayOffer ?? null;
                    peerCursors.resolve({
                        have: message.body.have,
                        wantAttachments: message.body.wantAttachments,
                        haveAttachments: message.body.haveAttachments,
                        ...(message.body.catalogue === undefined ? {} : { catalogue: message.body.catalogue }),
                        ...(message.body.payloadVersions === undefined
                            ? {}
                            : { payloadVersions: message.body.payloadVersions }),
                    });
                    break;
                case MESSAGE_TYPE.batch: {
                    if (message.body.view !== undefined)
                        peerView = message.body.view;
                    const { deviceId: log, after: last, before } = message.body;
                    if (before !== undefined && last !== null && !counted.has(log)) {
                        counted.add(log);
                        const held = await options.store.countRows((row) => row.deviceId === log && row.id <= last);
                        if (held < before)
                            behind.set(log, before - held);
                    }
                    received.rows += message.body.rows.length;
                    // Row by row, and a row that does not parse costs one row. See `batchBodySchema`.
                    const rows = [];
                    const entries = message.body.entries ?? [];
                    if (entries.length > 0 && options.takeEntries !== undefined)
                        await options.takeEntries(entries);
                    for (const row of message.body.rows) {
                        const parsed = syncEntrySchema.safeParse(row);
                        if (!parsed.success)
                            received.rejected += 1;
                        // Parsed is not the same as admitted: see `SessionOptions.admit`.
                        else if (!options.admit(parsed.data, entries))
                            received.rejected += 1;
                        else
                            rows.push(parsed.data);
                    }
                    const result = await options.store.applyRows(rows);
                    received.inserted += result.inserted;
                    received.skipped += result.skipped;
                    // A revocation is an ordinary row that happens to mean something. It is applied after
                    // it has landed, **on every delivery**, not only the one that first inserted it
                    // (2026-10-16, the review of PR #121): a session that died between the two left the
                    // row stored and the removal undone, and acting only on new rows meant it stayed
                    // undone. Applying it again removes nothing the first application removed, because a
                    // revocation covers only rows written before it (`applyRevocation`).
                    const revocations = rows.filter((row) => row.kind === 'revoke' && honours(row));
                    if (revocations.length > 0) {
                        const report = await honourRevocations(options.store, revocations, {
                            holderDeviceId: options.identity.deviceId,
                            ...(options.honoured === undefined
                                ? {}
                                : { honoured: await options.honoured.held() }),
                        });
                        await options.honoured?.keep(report.honoured);
                        received.revoked += report.removed;
                    }
                    break;
                }
                case MESSAGE_TYPE.attachment: {
                    const meta = message.body;
                    // No bytes follow for a digest this side said it holds, or already took this session:
                    // the attachment is a second name for bytes that are here (see the send loop).
                    await abandonPending('another attachment began before this one ended');
                    if (advertised.has(meta.sha256) || committed.has(meta.sha256)) {
                        pending = null;
                        const ok = await linkHeld(meta);
                        if (ok)
                            received.attachments += 1;
                        else
                            received.rejected += 1;
                        break;
                    }
                    // An unfinished one is abandoned rather than committed short: its digest is its
                    // name, and the next session will simply not see it in `haveAttachments`.
                    const channel = createChunkChannel();
                    const put = options.store.putAttachment(meta, channel.chunks).catch(() => false);
                    // A store that answers without reading (an id it already holds) frees the channel.
                    void put.finally(() => channel.close());
                    pending = { kind: 'attachment', meta, channel, put, length: 0 };
                    // An empty file has no bytes to wait for.
                    if (meta.byteSize === 0)
                        await commitPending(pending);
                    break;
                }
                case MESSAGE_TYPE.statements:
                    // Unread here and believed only by the app's catalogue; a side that never said it speaks
                    // the catalogue was not offered any, and takes none.
                    if (options.catalogue !== undefined)
                        catalogue.statementsKept += await options.catalogue.takeStatements(message.body.items);
                    break;
                case MESSAGE_TYPE.module:
                    await abandonPending('a module began before the attachment ended');
                    pending = {
                        kind: 'module',
                        sha256: message.body.sha256,
                        byteSize: message.body.byteSize,
                        parts: [],
                        length: 0,
                    };
                    break;
                case MESSAGE_TYPE.chunk: {
                    if (pending === null)
                        throw new ProtocolError('attachment bytes with no attachment');
                    received.bytes += message.bytes.length;
                    pending.length += message.bytes.length;
                    if (pending.kind === 'module') {
                        pending.parts.push(message.bytes);
                        if (pending.length < pending.byteSize)
                            break;
                        const bytes = concatBytes(pending.parts);
                        const asked = wanted.has(pending.sha256) && options.catalogue !== undefined;
                        if (asked &&
                            bytes.length === pending.byteSize &&
                            bytesToHex(sha256Digest(bytes)) === pending.sha256 &&
                            (await options.catalogue.putModule(pending.sha256, bytes))) {
                            catalogue.modulesKept += 1;
                            wanted.delete(pending.sha256);
                        }
                        pending = null;
                        break;
                    }
                    // Waits until the store took the chunk: the backpressure that keeps one file out of
                    // memory reaches the transport from here.
                    await pending.channel.push(message.bytes);
                    if (pending.length >= pending.meta.byteSize)
                        await commitPending(pending);
                    break;
                }
                case MESSAGE_TYPE.done:
                    peerSaidDone = true;
                    break;
            }
        }
    }
    // The send pump waits on the peer's cursors, which only the receive pump can deliver. When
    // receiving stops for any reason (the peer hung up, or went quiet past `idleMs`) the send pump
    // is released there and then; releasing it only after both settled was a deadlock whenever the
    // peer stopped before sending its cursors (sitting 4, 2026-10-08). A no-op once they arrived.
    const [sendOutcome, receiveOutcome] = await Promise.allSettled([
        send(),
        receive().finally(() => peerCursors.reject(new PeerStreamError('the session ended before the peer sent its cursors'))),
    ]);
    // A send that is still blocked on cursors the peer never sent has to be released, or the
    // session would hold the process open waiting for a phone that has already hung up.
    peerCursors.reject(new PeerStreamError('the session ended before the peer sent its cursors'));
    for (const outcome of [receiveOutcome, sendOutcome]) {
        if (outcome.status === 'rejected') {
            const error = outcome.reason;
            const name = error instanceof Error ? error.name : 'Error';
            // A protocol or crypto failure is not a dropped call and must not be reported as one.
            if (error instanceof ProtocolError || name === 'DecryptionError')
                throw error;
            reason ??= name;
        }
    }
    try {
        await stream.close();
    }
    catch {
        // Closing a stream that is already gone is the normal ending of an interrupted session.
    }
    const complete = peerSaidDone && weSaidDone && reason === undefined;
    return {
        status: complete ? 'complete' : 'interrupted',
        peerIdentityKey: peer.half.identityKey,
        path: stream.path(),
        reach: reachOf(stream),
        sent,
        received,
        catalogue,
        cursors: await options.store.cursors(),
        peerHave,
        sentThrough: complete
            ? [...readThrough].map(([deviceId, lastUlid]) => ({ deviceId, lastUlid }))
            : [],
        behind: [...behind].map(([deviceId, rows]) => ({ deviceId, rows })),
        tooLarge,
        peerView,
        peerRelayOffer,
        timings: { handshakeMs, firstMessageMs, totalMs: now() - started },
        ...(complete ? {} : { reason: reason ?? 'the peer stopped before saying it was done' }),
    };
}
/** Exported for the harness: the container's chunk size, which bounds a send's memory. */
export const SESSION_CHUNK_BYTES = STREAM_CHUNK_BYTES;
function createChunkChannel() {
    let held = null;
    let ended = false;
    let failure = null;
    let closed = false;
    let wakeReader = null;
    let wakeWriter = null;
    const reader = () => {
        const wake = wakeReader;
        wakeReader = null;
        wake?.();
    };
    const writer = () => {
        const wake = wakeWriter;
        wakeWriter = null;
        wake?.();
    };
    const close = () => {
        closed = true;
        held = null;
        writer();
    };
    return {
        chunks: (async function* () {
            try {
                for (;;) {
                    if (held !== null) {
                        const chunk = held;
                        held = null;
                        writer();
                        yield chunk;
                        continue;
                    }
                    if (failure !== null)
                        throw failure;
                    if (ended)
                        return;
                    await new Promise((resolve) => {
                        wakeReader = resolve;
                    });
                }
            }
            finally {
                close();
            }
        })(),
        push(chunk) {
            if (closed || ended)
                return Promise.resolve();
            held = chunk;
            reader();
            return new Promise((resolve) => {
                if (closed || held === null)
                    resolve();
                else
                    wakeWriter = resolve;
            });
        },
        end() {
            ended = true;
            reader();
        },
        fail(error) {
            failure = error;
            ended = true;
            reader();
        },
        close,
    };
}
/** The lower of the peer's cursor and this side's own for one log; null is before every row. */
function lowerCursor(peers, own, deviceId) {
    if (own === undefined || !own.has(deviceId))
        return peers;
    const mine = own.get(deviceId) ?? null;
    if (peers === null || mine === null)
        return null;
    return mine < peers ? mine : peers;
}
function reachOf(stream) {
    try {
        return stream.reach?.() ?? null;
    }
    catch {
        return null;
    }
}
