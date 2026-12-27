import { asKey, bytesToHex, concatBytes, createByteReader, hkdfSha256, sha256, utf8, x25519, } from './deps.js';
import { certifyTransportKey, deriveTransportSeed, signHello, verifyHello, verifyTransportCertificate, SESSION_KEY_BYTES, } from './identity.js';
import { FRAME_LIFE_DAYS } from './frame-life.js';
import { ProtocolError } from './messages.js';
import { encodeHandshake, frameHandshake, openMessages, readHandshake, sealMessages } from './wire.js';
import { environment } from './environment.js';
/**
 * The always-on node's half of the protocol — and the reason it needs one.
 *
 * ADR-14 §2 fixes the always-on node as "a design input, not an afterthought", and §Context is
 * blunt about why: a daughter in Pokhara and a patient in Kathmandu are rarely awake to the
 * same minute. The spike found the consequence the ADR had not drawn out. `session.ts` derives
 * its key from an **ephemeral exchange in both directions** — which is the right thing between
 * two live phones, and impossible against a peer who is not there. Store-and-forward cannot
 * use the session handshake at all: there is nobody to answer it.
 *
 * So there is a second mode, and it changes nothing above it. Each device derives a **static
 * X25519 mailbox key from its identity seed** and publishes it certified by the Ed25519
 * identity — §2's "derived from, or certified by", both clauses at once. A sender does an
 * ephemeral-to-static exchange against that key, seals exactly the same messages into exactly
 * the same container, and hands the blob to the mirror addressed to the recipient's public
 * key. The mirror holds bytes it cannot open; the recipient dials in whenever it next has
 * signal and opens them with a key it never sent anywhere.
 *
 * What is lost, and should be said plainly rather than discovered later: the live session has
 * forward secrecy and this does not. A mailbox blob that is captured today, and a mailbox key
 * compromised in a year, is a blob that can be read — where the same capture of a live session
 * is not, because both ephemeral keys are long gone. That is the price of the daughter in
 * Pokhara, it is paid only by what goes through the mirror, and rotating the mailbox key
 * (a new `label`, re-certified) is what bounds it.
 */
const MAILBOX_LABEL = 'mailbox/v1';
const MAILBOX_INFO = utf8('tapp-peer/mailbox/v1');
/**
 * The device's mailbox key, deterministic in its identity seed.
 *
 * Deterministic on purpose: a phone restored from a `.tappbak` onto new hardware derives the
 * same mailbox key and can still open what the mirror was holding for it while it was gone —
 * which is the whole lost-device story ADR-02 §Backup exists for, extended one step.
 */
export function mailboxKey(identity, label = MAILBOX_LABEL) {
    const secretKey = asKey('mailbox', deriveTransportSeed(identity, label));
    const publicKey = asKey('mailbox', x25519.getPublicKey(secretKey));
    return { secretKey, publicKey, certificate: certifyTransportKey(identity, publicKey) };
}
/**
 * **The mailbox key rotates every 30 days and at every revocation** (founder, 2026-10-24; ADR-16
 * §Open questions). What it bounds is said above: a mailbox secret that leaks opens only what was
 * sealed to it, so a key that changes monthly, and at once when a share ends, leaks at most one
 * window's frames, and none sealed after the share it was meant for had ended.
 *
 * A key is still derived, not stored: its label names the 30-day period and how many shares the
 * account has ended, and both are read from the clock and from the account's own log, so a phone
 * restored from a `.tappbak` derives the same keys and opens what was waiting. The honest limit:
 * **the identity seed derives every one of them**, past keys included, so rotation bounds a leaked
 * mailbox secret and not a leaked seed, which is ADR-03's to protect.
 */
export const MAILBOX_ROTATION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The 30-day period a moment falls in, counted from the epoch. */
export function mailboxPeriod(at) {
    return Math.floor(at / (MAILBOX_ROTATION_DAYS * DAY_MS));
}
/** The label of the key current at `at`, for an account that had ended `revocations` shares. */
export function mailboxLabel(at, revocations) {
    return `${MAILBOX_LABEL}/p${mailboxPeriod(at)}/r${revocations}`;
}
/**
 * Every label that was current in the `windowMs` before `now`, newest first, with the original
 * unrotated label last: what a device keeps opening while frames sealed to an older key can
 * still be waiting (the frame life, ADR-15 §3). `revokedAt` is when each of the account's
 * revocations was made, in epoch milliseconds.
 */
export function mailboxLabelsHeld(now, revokedAt, windowMs) {
    const sorted = [...revokedAt].sort((a, b) => a - b);
    const countAt = (at) => sorted.filter((when) => when <= at).length;
    const since = now - windowMs;
    // The moments the label changed inside the window: a period boundary or a revocation.
    const moments = new Set([since, now]);
    for (let period = mailboxPeriod(since) + 1; period <= mailboxPeriod(now); period += 1) {
        moments.add(period * MAILBOX_ROTATION_DAYS * DAY_MS);
    }
    for (const when of sorted)
        if (when > since && when <= now)
            moments.add(when);
    const labels = [...moments].sort((a, b) => b - a).map((at) => mailboxLabel(at, countAt(at)));
    return [...new Set(labels), MAILBOX_LABEL];
}
/**
 * How long a key is still opened with after it stops being current: the frame life (ADR-15 §3)
 * and a day, for a frame deposited just before it expired and collected just after.
 */
export const MAILBOX_HOLD_MS = (FRAME_LIFE_DAYS + 1) * DAY_MS;
/** A label `mailboxLabel` could have made, or the original one. */
function isMailboxLabel(label) {
    return (typeof label === 'string' && (label === MAILBOX_LABEL || label.startsWith(`${MAILBOX_LABEL}/`)));
}
/**
 * The labels a device remembers having published, newest first: the one its directory record
 * carries now and the one before it. Anything that is not a label is dropped, so whatever a
 * store hands back can be passed straight in.
 *
 * **Two, not one** (2026-11-02). A sender seals to whatever the directory said, and the directory
 * says what this device published at its last run, however long ago. A run publishes before it
 * collects, so a device back from longer than `MAILBOX_HOLD_MS` away has already replaced the
 * label its waiting frames were sealed to; the one before is what still opens them. TApp kept one
 * from 2026-10-24 to 2026-11-02 and lost that case to its own publish.
 */
export function rememberPublished(remembered, label) {
    return [label, ...remembered.filter(isMailboxLabel).filter((held) => held !== label)].slice(0, 2);
}
/**
 * Every label a frame waiting at `now` can have been sealed to, newest first: what
 * `mailboxLabelsHeld` gives over `MAILBOX_HOLD_MS`, then the labels `rememberPublished` kept.
 *
 * `aheadMs` also holds the key that becomes current within that long after `now`. One device
 * needs none, since its own clock both publishes and opens. The clinic needs it: its computers
 * publish one record under one key, and the one whose clock runs ahead turns the key first.
 */
export function mailboxLabelsToOpen(now, revokedAt, published, aheadMs = 0) {
    const held = mailboxLabelsHeld(now + aheadMs, revokedAt, MAILBOX_HOLD_MS + aheadMs);
    const remembered = published.filter(isMailboxLabel).filter((label) => !held.includes(label));
    return [...held, ...remembered];
}
/** The first 16 hex characters of a mailbox public key's SHA-256: which key a blob was sealed to. */
function keyFingerprint(publicKey) {
    return bytesToHex(sha256(publicKey)).slice(0, 16);
}
const SEALED_TO = /~k([0-9a-f]{16})$/;
/** The address a sender seals to for this identity, from its mailbox key under `label`. */
export function addressOf(identity, label = MAILBOX_LABEL) {
    const key = mailboxKey(identity, label);
    return {
        identityKey: identity.publicKey,
        mailboxKey: key.publicKey,
        certificate: key.certificate,
    };
}
const mailboxSessionKey = (shared, helloBytes, recipient) => hkdfSha256(shared, sha256(concatBytes([helloBytes, recipient])), MAILBOX_INFO, SESSION_KEY_BYTES);
/**
 * Seals messages for a peer who is not online, as one blob the mirror can hold.
 *
 * The blob is a session with one half: the same magic, the same handshake header, the same
 * chunk-sealed frames. A reader that can open a live session can open this, which is what
 * keeps `wire.ts` from growing a second format (ADR-03 §Revisit).
 */
export async function* sealForMailbox(identity, to, messages, sessionId) {
    if (!verifyTransportCertificate(to.identityKey, to.mailboxKey, to.certificate)) {
        throw new ProtocolError('that mailbox key is not certified by that identity');
    }
    // Seeded from the app's CSPRNG (`expo-crypto`, via `deps.ts`). Unseeded, `@noble` reaches for
    // `globalThis.crypto`, which Hermes does not have: the first real sync on a Galaxy M16 threw
    // here while every Node test passed (2026-09-23).
    const ephemeral = x25519.keygen(environment().random(32));
    const nonceBase = environment().random(16);
    // Which of the recipient's keys this was sealed to (2026-10-24), so a recipient holding
    // several opens it with the right one. Signed with the rest of the hello; the session id is at
    // most 64 characters, so the caller's part is cut to make room.
    const sealedTo = `${sessionId.slice(0, 46)}~k${keyFingerprint(to.mailboxKey)}`;
    const helloBytes = encodeHandshake({
        sessionId: sealedTo,
        role: 'initiator',
        half: {
            identityKey: identity.publicKey,
            ephemeralKey: ephemeral.publicKey,
            nonceBase,
            signature: signHello(identity, sealedTo, ephemeral.publicKey, nonceBase),
        },
    });
    const key = mailboxSessionKey(x25519.getSharedSecret(ephemeral.secretKey, to.mailboxKey), helloBytes, to.mailboxKey);
    yield frameHandshake(helloBytes);
    yield* sealMessages(key, nonceBase, sha256(concatBytes([helloBytes, to.mailboxKey])), messages);
}
/**
 * Opens a blob the mirror was holding. Throws if it was not sealed to this device.
 *
 * `labels` are the keys this device still opens with (`mailboxLabelsHeld`); by default only the
 * original one. A blob names the key it was sealed to; one that names none was sealed by a build
 * from before rotation, to the original key.
 */
export async function openFromMailbox(identity, blob, labels = [MAILBOX_LABEL]) {
    const reader = createByteReader(blob);
    const hello = await readHandshake(reader);
    if (!verifyHello(hello.sessionId, hello.half)) {
        throw new ProtocolError('the sender did not sign its own handshake');
    }
    const named = SEALED_TO.exec(hello.sessionId)?.[1];
    const own = named === undefined
        ? mailboxKey(identity)
        : labels
            .map((label) => mailboxKey(identity, label))
            .find((key) => keyFingerprint(key.publicKey) === named);
    if (own === undefined) {
        throw new ProtocolError('that was sealed to a mailbox key this device no longer opens with');
    }
    const key = mailboxSessionKey(x25519.getSharedSecret(own.secretKey, hello.half.ephemeralKey), hello.bytes, own.publicKey);
    return {
        senderIdentityKey: hello.half.identityKey,
        messages: openMessages(key, hello.half.nonceBase, sha256(concatBytes([hello.bytes, own.publicKey])), reader.rest()),
    };
}
/** A mailbox in a Map. Tests only — the real one authorises, and this cannot. */
export function createMemoryMailbox() {
    const held = new Map();
    let counter = 0;
    return {
        held: () => held.size,
        async deposit(blob) {
            counter += 1;
            held.set(`frame-${counter}`, { blob, from: 'memory', rev: `1-${counter}` });
        },
        async collect(options) {
            const limit = options?.limit ?? Number.POSITIVE_INFINITY;
            return [...held.entries()].slice(0, limit).map(([id, item]) => ({
                receipt: { id, rev: item.rev },
                blob: item.blob,
                from: item.from,
            }));
        },
        async purgeCollected(receipts) {
            for (const receipt of receipts)
                held.delete(receipt.id);
        },
        async waitForMail() {
            return this.collect();
        },
    };
}
