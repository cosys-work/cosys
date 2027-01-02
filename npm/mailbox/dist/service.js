/**
 * A mailbox service: who may leave sealed mail for whom, and who may collect it.
 *
 * CouchDB holds the frames and cannot read them. This service holds no frame. It keeps the signed
 * record each person publishes about themselves, checks a signature for every request, and hands out
 * short-lived tokens that open one mailbox in one direction:
 *
 * - `POST /challenge` gives a nonce, and `POST /token` a token for a signature over it.
 * - `GET` and `PUT /directory/<key>` read and store a person's own signed record. Its `deposits` and
 *   `groups` say who may write to them, and nobody else can change them.
 * - `POST /purge` removes frames for the person whose mailbox they are in, which CouchDB lets only a
 *   server administrator do.
 * - `POST /stamp` signs the digests of frames a sender is about to deposit with the service's stamping
 *   key and its clock (`stamp.ts`), and `GET /stamp` gives that key. Without a stamping key, both are
 *   refused.
 *
 * There is no account, password or session. A key that can sign can collect its own mail.
 *
 * @module
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createServer, } from 'node:http';
import { callerKey, UNKNOWN_ADDRESS } from "./address.js";
import { corsHeaders } from "./cors.js";
import { verifySignedRecord } from "./record.js";
import { DESIGN_DOCUMENT, FRAME_WINDOW_MS } from "./rules.js";
import { createStamper, stampRequestDigests } from "./stamp.js";
import { mintToken, newNonce, verifyChallenge } from "./tokens.js";
/**
 * Frames one depositor may have waiting in one mailbox, whatever their dates: the depositor writes
 * the date, so counting by it would count nothing. Collecting makes room again.
 */
export const DEPOSIT_QUOTA = 5_000;
/** Unconsumed challenges held at once. A challenge costs nothing to ask for, so the table is bounded. */
export const MAX_TRACKED_NONCES = 100_000;
/** The largest request body the listener reads. The largest real one is a directory record. */
export const MAX_BODY_BYTES = 1024 * 1024;
/**
 * Mailboxes made for callers at one address in 24 hours. A key costs nothing and an address does, so
 * this bounds a loop that mints keys. One address can be a clinic's Wi-Fi or a town behind a
 * carrier's NAT, so it is far above what those reach in a day.
 */
export const MAILBOXES_PER_ADDRESS_PER_DAY = 200;
/** Addresses the count above holds at once. */
export const MAX_TRACKED_ADDRESSES = 100_000;
/**
 * How far ahead of the service's clock a record may be dated: what `createDirectoryClient` reads one
 * to. Dated further, it would outrank every record its owner publishes after it.
 */
export const RECORD_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
/** The most ids CouchDB purges in one request (`max_document_id_number`). */
export const PURGE_CHUNK = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A nonce is good for one signature and two minutes. */
const NONCE_TTL_MS = 120_000;
const hex64 = /^[0-9a-f]{64}$/;
const SCOPE = /^[0-9a-f]{1,64}$|^g[0-9a-f]{1,32}$/;
/**
 * What a one-time pairing code is kept as: a digest bound to the key it was offered for, so a code
 * printed for one opens nothing at another. `pairingCodeDigest` in `@cosys/peer`, byte for byte.
 */
export function pairingCodeDigest(ownerHex, code) {
    return createHash('sha256')
        .update(`tapp-bridge/pairing-code/v1\n${ownerHex}\n${code}`, 'utf8')
        .digest('hex');
}
/** Where a spent code is kept: once in all, or once a person for a reusable offer. */
const spentCodeId = (ownerHex, digest, depositorHex) => `intake-${ownerHex}-${digest}${depositorHex === null ? '' : `-${depositorHex}`}`;
/**
 * What a record lists for one depositor: a digest of the depositor's key with the pass that only the
 * two of them can make. `@cosys/peer`'s `couch/pair.ts`, byte for byte, and `pairName` below too.
 */
export const depositorEntry = (depositorHex, passHex) => createHash('sha256')
    .update(`tapp-mailbox-entry/v1\n${depositorHex}\n${passHex}`, 'utf8')
    .digest('hex');
/** What the mailbox two people share is named by. It does not follow from the entry. */
export const pairName = (passHex) => createHash('sha256').update(`tapp-mailbox-name/v1\n${passHex}`, 'utf8').digest('hex');
const fieldsOf = (body) => typeof body === 'object' && body !== null ? body : {};
const refuse = (status, error) => ({ status, body: { error } });
const isKey = (value) => typeof value === 'string' && hex64.test(value);
/**
 * The name of one mailbox: a relationship and not a person, or a group the recipient allowed. A
 * relationship goes by a name only its two people can work out (`pairName`), so that CouchDB's answer
 * about a name that exists tells nobody else that the two write to each other.
 */
const mailboxName = (recipientHex, scopeHex) => `mbx-${recipientHex}-${scopeHex}`;
/**
 * The membership roles that make a token work on this database and on no other. Each names the
 * recipient, so a depositor one person allowed is a member of nobody else's mailbox.
 */
const membership = (recipientHex, scopeHex) => ({
    collect: `c-${recipientHex}`,
    deposit: `d-${recipientHex}-${scopeHex}`,
});
/** Creates the service. It opens nothing until `listen`. */
export function createMailboxService(options) {
    const { couchUrl, signingKeyPem, keyId = 'mailbox' } = options;
    const directory = options.directoryDatabase ?? 'mailbox-directory';
    const doFetch = options.fetch ?? globalThis.fetch;
    const now = options.now ?? Date.now;
    const frameTtlMs = options.frameTtlMs ?? FRAME_WINDOW_MS;
    const perDay = options.mailboxesPerAddressPerDay ?? MAILBOXES_PER_ADDRESS_PER_DAY;
    const trustedProxies = options.trustedProxies ?? new Set();
    const stamper = options.stampingSeed === undefined ? null : createStamper(options.stampingSeed);
    const authorization = `Basic ${Buffer.from(options.couchAuth).toString('base64')}`;
    const nonces = new Map();
    /** Address key to the times a mailbox was made for a caller there. In memory: a restart forgets it. */
    const creations = new Map();
    async function couch(path, init = {}) {
        const response = await doFetch(`${couchUrl}${path}`, {
            ...init,
            headers: {
                'content-type': 'application/json',
                authorization,
                ...init.headers,
            },
        });
        const text = await response.text();
        let body = null;
        if (text !== '') {
            try {
                body = JSON.parse(text);
            }
            catch {
                body = text;
            }
        }
        return { status: response.status, ok: response.ok, body };
    }
    const put = (path, body) => couch(path, { method: 'PUT', body: JSON.stringify(body) });
    /** Keeps a challenge. Expired ones go first, and a table still full refuses. */
    function trackNonce(nonce, challenge) {
        if (nonces.size >= MAX_TRACKED_NONCES) {
            const at = now();
            for (const [key, held] of nonces)
                if (held.expires < at)
                    nonces.delete(key);
        }
        if (nonces.size >= MAX_TRACKED_NONCES)
            return false;
        nonces.set(nonce, challenge);
        return true;
    }
    /** One signature, one use: a nonce is gone once it is read, whatever becomes of the request. */
    function takeChallenge(nonce) {
        const issued = nonces.get(nonce);
        nonces.delete(nonce);
        return issued === undefined || issued.expires < now() ? null : issued;
    }
    function mailboxRefusal(body, client) {
        const refused = extension.refuseMailbox?.(body) ?? null;
        if (refused !== null)
            return refused;
        const since = now() - DAY_MS;
        const recent = (creations.get(client) ?? []).filter((at) => at > since);
        if (recent.length > 0)
            creations.set(client, recent);
        else
            creations.delete(client);
        if (recent.length >= perDay)
            return refuse(429, 'enough mailboxes have been made from this address today');
        if (recent.length === 0 && creations.size >= MAX_TRACKED_ADDRESSES) {
            for (const [key, times] of creations)
                if (!times.some((at) => at > since))
                    creations.delete(key);
            // Every address held is still inside its day, so a new one cannot be told apart from them.
            if (creations.size >= MAX_TRACKED_ADDRESSES)
                return refuse(503, 'the service is making too many mailboxes; try again later');
        }
        return null;
    }
    function noteMailboxMade(client) {
        creations.set(client, [...(creations.get(client) ?? []), now()]);
    }
    /** The rules are written when the database is made, so an older mailbox may still run old ones. */
    async function ensureRules(database) {
        const current = await couch(`/${database}/_design/mailbox`);
        if (current.ok && current.body?.validate_doc_update === DESIGN_DOCUMENT.validate_doc_update)
            return;
        const revision = current.ok && typeof current.body?._rev === 'string' ? { _rev: current.body._rev } : {};
        await put(`/${database}/_design/mailbox`, { ...DESIGN_DOCUMENT, ...revision });
    }
    async function ensureMailbox(recipientHex, scopeHex) {
        const database = mailboxName(recipientHex, scopeHex);
        const roles = membership(recipientHex, scopeHex);
        const wanted = [roles.collect, roles.deposit];
        // Nobody administers a mailbox, its owner included: CouchDB keeps `_purge` for server
        // administrators, so this service purges for the recipient, against a signature.
        const security = { admins: { names: [], roles: [] }, members: { names: [], roles: wanted } };
        const existing = await couch(`/${database}`);
        if (existing.status === 404) {
            await couch(`/${database}`, { method: 'PUT' });
            await put(`/${database}/_design/mailbox`, DESIGN_DOCUMENT);
            await put(`/${database}/_security`, security);
            return database;
        }
        await ensureRules(database);
        const current = await couch(`/${database}/_security`);
        const held = current.ok ? current.body?.members?.roles : undefined;
        const matches = Array.isArray(held) &&
            held.length === wanted.length &&
            wanted.every((role) => held.includes(role));
        if (!matches)
            await put(`/${database}/_security`, security);
        return database;
    }
    async function ensureDirectory() {
        const existing = await couch(`/${directory}`);
        if (existing.status === 404)
            await couch(`/${directory}`, { method: 'PUT' });
    }
    async function readRecord(identityHex) {
        const response = await couch(`/${directory}/${identityHex}`);
        return response.ok ? response.body : null;
    }
    async function readVerifiedRecord(identityHex) {
        const stored = await readRecord(identityHex);
        if (stored === null || stored.record?.identity !== identityHex)
            return null;
        return verifySignedRecord(stored) ? stored : null;
    }
    /** Purges in chunks CouchDB takes. Stops at one that fails, and says how many certainly went. */
    async function purge(database, revisions) {
        const entries = Object.entries(revisions);
        for (let at = 0; at < entries.length; at += PURGE_CHUNK) {
            const chunk = Object.fromEntries(entries.slice(at, at + PURGE_CHUNK));
            const purged = await couch(`/${database}/_purge`, {
                method: 'POST',
                body: JSON.stringify(chunk),
            });
            if (!purged.ok)
                return { purged: at, complete: false };
        }
        return { purged: entries.length, complete: true };
    }
    async function withinQuota(database, depositorHex, quota = DEPOSIT_QUOTA) {
        // The ids alone: the change feed would read every frame's bytes to count them.
        const response = await couch(`/${database}/_find`, {
            method: 'POST',
            body: JSON.stringify({ selector: { from: depositorHex }, fields: ['_id'], limit: quota }),
        });
        // A mailbox that is not there yet holds nothing. Any other failure refuses the deposit.
        if (response.status === 404)
            return true;
        const docs = response.ok ? response.body?.docs : null;
        return Array.isArray(docs) && docs.length < quota;
    }
    /** A purge and not a delete: a deleted document can still be read by its old revision. */
    async function sweep() {
        const all = await couch('/_all_dbs');
        if (!all.ok || !Array.isArray(all.body))
            return { swept: 0 };
        const cutoff = new Date(now() - frameTtlMs).toISOString();
        let swept = 0;
        let incomplete = 0;
        for (const database of all.body.filter((name) => name.startsWith('mbx-'))) {
            await ensureRules(database);
            const changes = await couch(`/${database}/_changes?include_docs=true`);
            if (!changes.ok)
                continue;
            const stale = {};
            for (const row of changes.body.results ?? []) {
                if (!row.doc || row.deleted || String(row.id).startsWith('_design/'))
                    continue;
                if (typeof row.doc.at === 'string' && row.doc.at < cutoff)
                    stale[row.id] = [row.changes[0].rev];
            }
            const result = await purge(database, stale);
            swept += result.purged;
            if (!result.complete)
                incomplete += 1;
        }
        return incomplete > 0 ? { swept, incomplete } : { swept };
    }
    function mint(token) {
        return mintToken({ ...token, privateKeyPem: signingKeyPem, kid: keyId, now });
    }
    const extension = options.extend?.({
        now,
        couch,
        takeChallenge,
        readVerifiedRecord,
        ensureDirectory,
        ensureRules,
        withinQuota,
        mailboxRefusal,
        noteMailboxMade,
        mint,
    }) ?? {};
    function challenge(body) {
        const { identity, database, role } = body;
        if (!isKey(identity) || (role !== 'deposit' && role !== 'collect'))
            return refuse(400, 'a challenge names a key and a role');
        const nonce = newNonce();
        const expires = now() + NONCE_TTL_MS;
        if (!trackNonce(nonce, { identity, database: String(database), role, expires }))
            return refuse(503, 'too many challenges are open; ask again shortly');
        return { status: 200, body: { nonce } };
    }
    /** The offer a one-time code opens in this record, for the group it is offered into. */
    function offerFor(record, owner, scopeHex, code) {
        const offered = record?.intake;
        if (typeof code !== 'string' || !offered || scopeHex !== `g${offered.group}`)
            return null;
        const digest = /^[0-9a-f]{32}$/.test(code) ? pairingCodeDigest(owner, code) : '';
        const offer = offered.offers.find((one) => one.digest === digest);
        if (offer === undefined || Date.parse(offer.until) <= now())
            return null;
        return { digest, reusable: offer.reusable === true };
    }
    async function token(body, client) {
        const { identity, nonce, recipient, role } = body;
        const signatureBase64 = typeof body.signature === 'string' ? body.signature : '';
        const issued = takeChallenge(nonce);
        if (issued === null)
            return refuse(401, 'that challenge has expired');
        if (issued.identity !== identity || issued.role !== role)
            return refuse(401, 'that challenge was issued for something else');
        const target = issued.role === 'collect' ? issued.identity : recipient;
        if (!isKey(target))
            return refuse(400, 'no mailbox named');
        // The secret the two people of a mailbox share. A depositor shows it for itself, and a collector
        // names whom the mailbox is for.
        const pass = isKey(body.pass) ? body.pass : null;
        const depositor = issued.role === 'deposit' ? issued.identity : body.depositor;
        const entry = pass !== null && isKey(depositor) ? depositorEntry(depositor, pass) : null;
        // Which of the recipient's mailboxes: the one for this peer, or a group they allowed.
        const scopeHex = body.scope ?? (pass === null ? null : pairName(pass));
        if (typeof scopeHex !== 'string' || !SCOPE.test(scopeHex))
            return refuse(400, 'that token names no mailbox');
        const group = scopeHex.startsWith('g') ? scopeHex.slice(1) : null;
        if (issued.role === 'deposit') {
            // A group is a decision in the recipient's own signed record. The service reads it, and
            // cannot write it. A pairing code opens no token: `deposit` writes its one frame.
            const members = group === null ? [] : ((await readVerifiedRecord(target))?.record.groups?.[group] ?? []);
            const mayWrite = group === null
                ? pass !== null && scopeHex === pairName(pass)
                : entry !== null && members.includes(entry);
            if (!mayWrite)
                return refuse(403, 'that mailbox is not one you may write to');
        }
        const database = mailboxName(target, scopeHex);
        const proof = { nonce: nonce, identityHex: issued.identity, role: issued.role };
        if (!verifyChallenge({ ...proof, database, signatureBase64 }))
            return refuse(401, 'that signature does not hold');
        if (issued.role === 'deposit') {
            // Before the mailbox is made: a depositor nobody allowed gets no database on the way out.
            const allowed = (await readVerifiedRecord(target))?.record.deposits ?? [];
            if (entry === null || !allowed.includes(entry))
                return refuse(403, 'that mailbox has not allowed you to deposit');
            if (!(await withinQuota(database, issued.identity)))
                return refuse(429, 'this mailbox is holding enough from you already');
        }
        const fresh = (await couch(`/${database}`)).status === 404;
        if (issued.role === 'collect' && fresh) {
            // Made for collection only where the collector's own record expects mail; otherwise anybody
            // could make databases without end.
            const own = (await readVerifiedRecord(issued.identity))?.record;
            const expected = group !== null
                ? Array.isArray(own?.groups?.[group])
                : pass !== null &&
                    entry !== null &&
                    scopeHex === pairName(pass) &&
                    (own?.deposits ?? []).includes(entry);
            if (!expected)
                return { status: 404, body: { error: 'there is no mailbox here yet', empty: true } };
        }
        if (fresh) {
            const refused = mailboxRefusal(body, client);
            if (refused !== null)
                return refused;
        }
        await ensureMailbox(target, scopeHex);
        if (fresh)
            noteMailboxMade(client);
        const roles = membership(target, scopeHex);
        const minted = mint({
            identityHex: issued.identity,
            database,
            role: issued.role,
            allowFrom: issued.role === 'deposit' ? [issued.identity] : [],
            memberRoles: [roles[issued.role]],
        });
        return { status: 200, body: { token: minted, database } };
    }
    /**
     * One frame into an intake, by a pairing code. The service writes it: a token would make somebody
     * the recipient has not met a member of the intake, and a member reads it and writes without end.
     */
    async function deposit(body, client) {
        const { nonce, recipient, scope, frame } = body;
        const issued = takeChallenge(nonce);
        if (issued === null)
            return refuse(401, 'that challenge has expired');
        if (issued.identity !== body.identity || issued.role !== 'deposit')
            return refuse(401, 'that challenge was issued for something else');
        if (!isKey(recipient) || typeof scope !== 'string' || !SCOPE.test(scope))
            return refuse(400, 'no mailbox named');
        if (typeof frame !== 'string' || frame === '')
            return refuse(400, 'a deposit carries a frame');
        const database = mailboxName(recipient, scope);
        const signatureBase64 = typeof body.signature === 'string' ? body.signature : '';
        const proof = { nonce: nonce, identityHex: issued.identity, role: issued.role };
        if (!verifyChallenge({ ...proof, database, signatureBase64 }))
            return refuse(401, 'that signature does not hold');
        const offer = offerFor((await readVerifiedRecord(recipient))?.record, recipient, scope, body.code);
        if (offer === null)
            return refuse(403, 'that code opens nothing here');
        // Every refusal that can be known comes before the code is spent: it cannot be offered again.
        if ((await couch(`/${database}`)).status === 404) {
            const refused = mailboxRefusal(body, client);
            if (refused !== null)
                return refused;
            noteMailboxMade(client);
        }
        await ensureMailbox(recipient, scope);
        if (!(await withinQuota(database, issued.identity)))
            return refuse(429, 'this mailbox is holding enough from you already');
        // Of two racing presentations only one can create the marker.
        await ensureDirectory();
        const marker = `/${directory}/${spentCodeId(recipient, offer.digest, offer.reusable ? issued.identity : null)}`;
        const spent = await put(marker, { spentAt: new Date(now()).toISOString() });
        if (spent.status === 409)
            return refuse(403, 'that code has been used');
        if (!spent.ok)
            return refuse(500, 'could not spend that code');
        // As the depositor and not as the administrator, whom the mailbox's rules let past.
        const depositor = mint({
            identityHex: issued.identity,
            database,
            role: 'deposit',
            allowFrom: [issued.identity],
            memberRoles: [membership(recipient, scope).deposit],
        });
        const at = new Date(now()).toISOString();
        // A frame left with a code never asked for a receipt stamp: the service writes it and holds the
        // frame's bytes, so it stamps it here, as `POST /stamp` would have, when it has a stamping key.
        const stamp = stamper === null
            ? undefined
            : stamper.stamp(createHash('sha256').update(Buffer.from(frame, 'base64')).digest('hex'), at);
        const written = await couch(`/${database}/_bulk_docs`, {
            method: 'POST',
            headers: { authorization: `Bearer ${depositor}` },
            body: JSON.stringify({ docs: [{ from: issued.identity, frame, at, ...(stamp === undefined ? {} : { stamp }) }] }),
        }).catch(() => null);
        const row = written?.ok === true && Array.isArray(written.body) ? written.body[0] : null;
        if (row !== null && row !== undefined && row.error === undefined)
            return { status: 200, body: { ok: true } };
        // Nothing was left, so the code is still good.
        await couch(`${marker}?rev=${encodeURIComponent(String(spent.body?.rev))}`, {
            method: 'DELETE',
        });
        return row?.error === undefined
            ? refuse(502, 'the mailbox did not take that frame; try again')
            : refuse(400, 'the mailbox refused that frame');
    }
    async function getRecord(identityHex) {
        await ensureDirectory();
        const held = await readRecord(identityHex);
        if (held === null)
            return refuse(404, 'no record');
        const beside = Array.isArray(held.entries) && held.entries.length > 0 ? { entries: held.entries } : {};
        return { status: 200, body: { record: held.record, signature: held.signature, ...beside } };
    }
    async function putRecord(identityHex, body) {
        await ensureDirectory();
        if (fieldsOf(body.record).identity !== identityHex)
            return refuse(400, 'that record is about someone else');
        // The service acts on a record, so it stores only one its owner signed: otherwise a stranger
        // could replace anyone's allowlist.
        if (!verifySignedRecord(body))
            return refuse(403, 'that record is not signed by the key it names');
        const offeredAt = Date.parse(String(body.record.updatedAt));
        if (!(offeredAt <= now() + RECORD_AHEAD_MS))
            return refuse(400, 'that record is dated too far ahead; check the clock');
        // Two writes from one device race, so a conflict is tried again on the new revision. An older
        // record never replaces a newer one, and is answered as stored: its owner superseded it.
        let stored = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const existing = await couch(`/${directory}/${identityHex}`);
            const heldAt = Date.parse(String(existing.ok ? existing.body?.record?.updatedAt : ''));
            // One stored before the bound above, and past it, gives way to the first that is not.
            if (heldAt > offeredAt && heldAt <= now() + RECORD_AHEAD_MS)
                return { status: 200, body: { ok: true } };
            stored = await put(`/${directory}/${identityHex}`, {
                _id: identityHex,
                ...(existing.ok ? { _rev: existing.body._rev } : {}),
                record: body.record,
                signature: body.signature,
                entries: extension.besideRecord?.(body) ?? [],
            });
            if (stored.status !== 409)
                break;
        }
        return stored?.ok === true
            ? { status: 200, body: { ok: true } }
            : refuse(500, 'could not store');
    }
    async function purgeFrames(body) {
        const { identity, nonce, receipts, scope } = body;
        const issued = takeChallenge(nonce);
        if (issued === null)
            return refuse(401, 'that challenge has expired');
        if (!isKey(identity) || issued.identity !== identity || issued.role !== 'collect')
            return refuse(401, 'that challenge was issued for something else');
        if (typeof scope !== 'string' || !SCOPE.test(scope))
            return refuse(400, 'a purge names which mailbox');
        // The name carries the owner, so whose mailbox it is follows from the signature.
        const database = mailboxName(identity, scope);
        const signatureBase64 = typeof body.signature === 'string' ? body.signature : '';
        const proof = { nonce: nonce, identityHex: identity, role: 'collect' };
        if (!verifyChallenge({ ...proof, database, signatureBase64 }))
            return refuse(401, 'that signature does not hold');
        if (!Array.isArray(receipts) || receipts.length === 0)
            return refuse(400, 'nothing named');
        const revisions = {};
        for (const { id, rev } of receipts.map(fieldsOf)) {
            if (typeof id !== 'string' || typeof rev !== 'string' || id.startsWith('_design/'))
                continue;
            revisions[id] = [rev];
        }
        const { purged, complete } = await purge(database, revisions);
        return complete
            ? { status: 200, body: { purged } }
            : { status: 502, body: { error: 'the purge did not complete', purged } };
    }
    const handle = async (request, body, caller = {}) => {
        const client = caller.client ?? UNKNOWN_ADDRESS;
        const answered = (await extension.answer?.(request, body, client)) ?? null;
        if (answered !== null)
            return answered;
        // A base only so that the path parses. Nothing is dialled.
        const [, root, tail] = new URL(request.url ?? '/', 'http://127.0.0.1').pathname.split('/');
        const fields = fieldsOf(body);
        if (request.method === 'POST' && root === 'challenge')
            return challenge(fields);
        if (request.method === 'POST' && root === 'token')
            return token(fields, client);
        if (request.method === 'POST' && root === 'deposit')
            return deposit(fields, client);
        if (request.method === 'POST' && root === 'purge')
            return purgeFrames(fields);
        if (root === 'stamp' && request.method === 'GET')
            return stamper === null ? refuse(404, 'this mailbox stamps nothing') : { status: 200, body: { key: stamper.key } };
        if (root === 'stamp' && request.method === 'POST') {
            if (stamper === null)
                return refuse(404, 'this mailbox stamps nothing');
            const digests = stampRequestDigests(body);
            if (digests === null)
                return refuse(400, 'a stamp is asked for one to 64 digests');
            const at = new Date(now()).toISOString();
            return { status: 200, body: { key: stamper.key, stamps: digests.map((digest) => stamper.stamp(digest, at)) } };
        }
        if (root === 'directory' && isKey(tail)) {
            if (request.method === 'GET')
                return getRecord(tail);
            if (request.method === 'PUT')
                return putRecord(tail, fields);
        }
        return refuse(404, 'no such thing here');
    };
    function listen(port, { corsOrigins = [] } = {}) {
        const server = createServer((request, response) => {
            const cors = corsHeaders(request.headers.origin, corsOrigins);
            if (request.method === 'OPTIONS') {
                response.writeHead(204, cors).end();
                return;
            }
            if (extension.stream?.(request, response, cors) === true)
                return;
            const say = ({ status, body }, more = {}) => {
                response.writeHead(status, { ...cors, 'content-type': 'application/json', ...more });
                response.end(JSON.stringify(body));
            };
            const chunks = [];
            let size = 0;
            let refused = false;
            request.on('data', (chunk) => {
                if (refused)
                    return;
                size += chunk.length;
                if (size <= MAX_BODY_BYTES) {
                    chunks.push(chunk);
                    return;
                }
                refused = true;
                chunks.length = 0;
                say(refuse(413, 'that request is larger than this service takes'), { connection: 'close' });
            });
            request.on('end', () => {
                if (refused)
                    return;
                let body = null;
                try {
                    if (chunks.length > 0)
                        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                }
                catch {
                    body = null;
                }
                const client = callerKey({
                    remoteAddress: request.socket.remoteAddress,
                    forwardedFor: request.headers['x-forwarded-for'],
                }, trustedProxies);
                handle(request, body, { client }).then((answer) => say(answer), 
                // Nothing internal is told to a caller who may not have proved anything.
                () => say(refuse(500, 'the service could not complete that')));
            });
        });
        server.listen(port);
        return server;
    }
    return { handle, sweep, ensureMailbox, ensureDirectory, listen };
}
