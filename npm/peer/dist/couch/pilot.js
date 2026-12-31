import { bytesToHex, concatBytes, toBase64 } from '../deps.js';
import { openFromMailbox, sealForMailbox } from '../mailbox.js';
import { MESSAGE_TYPE, ProtocolError } from '../messages.js';
import { CouchClient } from './client.js';
import { createProvisioningClient, pilotMailboxName, } from './provisioning.js';
import { environment } from '../environment.js';
import { withoutTrailingSlashes } from '../server-url.js';
/** A document id is ours to choose, within what CouchDB and the design document accept. */
const PILOT_DOC_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_FRAME_BASE64 = 131_072;
/**
 * A `PilotClient` over the provisioning service at `options.service` and CouchDB at
 * `options.mailbox`.
 */
export function createPilotClient(options) {
    const provisioning = createProvisioningClient({ ...options, server: options.service });
    const mailboxServer = withoutTrailingSlashes(options.mailbox);
    return {
        consent: (key) => provisioning.pilotConsent(key),
        revoke: (key) => provisioning.pilotRevoke(key),
        erase: (subject, capability) => provisioning.pilotErase(subject, capability),
        async deposit(key, id, blob) {
            if (!PILOT_DOC_ID.test(id))
                throw new TypeError('a pilot document id is lowercase and short');
            const frame = toBase64(blob);
            if (frame.length > MAX_FRAME_BASE64) {
                throw new Error('a frame is bounded at 64 KiB by the container; this one is not');
            }
            const client = new CouchClient({
                database: `${mailboxServer}/${pilotMailboxName(key.publicKey)}`,
                token: provisioning.pilotTokenSource(key),
                ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
                ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
            });
            const [result] = await client.bulkDocs([
                { _id: id, from: bytesToHex(key.publicKey), frame, at: new Date(environment().now()).toISOString() },
            ]);
            if (result?.error === 'conflict')
                return 'already-held';
            if (result?.error !== undefined) {
                // The server is the authority on the allowlist. A refusal is the design working.
                throw new Error(`the pilot mailbox refused the deposit: ${result.error}`);
            }
            return 'stored';
        },
    };
}
/**
 * Seals one payload for the pilot's recipient, as one blob.
 *
 * **The same seal relationship mail uses**, unchanged: a one-sided session to a static,
 * certified mailbox key (ADR-14 finding 4), carrying one `chunk` message. No new message type,
 * because the only reader is the operator's own tool over the archive, and a protocol change for a
 * reader that never meets a phone would be a change every phone has to carry.
 *
 * The telemetry key signs the handshake. It has no `deviceId` and gets a fixed one here: a
 * `DeviceIdentity`'s id never goes on the wire (`encodeHandshake` names the key, the ephemeral,
 * the nonce and the signature), so this is a type obligation and not a disclosure.
 */
export async function sealPilotFrame(key, to, payload, sessionId) {
    // The one place a telemetry key fills an identity's slot, the seal's sender, said here by
    // widening it to plain bytes (PLAN M30-4 (b)): the frame goes to the pilot mailbox only.
    const sender = {
        deviceId: 'pilot',
        publicKey: key.publicKey,
        secretKey: key.secretKey,
    };
    const parts = [];
    for await (const part of sealForMailbox(sender, to, one({ type: MESSAGE_TYPE.chunk, bytes: payload }), sessionId)) {
        parts.push(part);
    }
    return concatBytes(parts);
}
/** The archive reader's half: opens a pilot frame with the recipient's identity. */
export async function openPilotFrame(recipient, blob) {
    const delivery = await openFromMailbox(recipient, one(blob));
    const chunks = [];
    for await (const message of delivery.messages) {
        if (message.type !== MESSAGE_TYPE.chunk)
            throw new ProtocolError('a pilot frame carries bytes only');
        chunks.push(message.bytes);
    }
    return { sender: delivery.senderIdentityKey, payload: concatBytes(chunks) };
}
async function* one(item) {
    yield item;
}
export { pilotMailboxName };
