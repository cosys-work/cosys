/**
 * A bridge on the estate's network: its directory record, deposits into patients' mailboxes, and
 * collection from its own.
 * @module
 */
import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { addressOf, createCouchMailbox, createDirectoryClient, createProvisioningClient, pairScope, } from '@cosys/peer';
/** The group a code's deposit lands in: the one group a bridge's record names. */
export const INTAKE_GROUP = '1';
/** A server's address without the slashes at its end. A loop, as `/\/+$/` is slow on a long run of them. */
function withoutTrailingSlashes(url) {
    let end = url.length;
    while (end > 0 && url[end - 1] === '/')
        end -= 1;
    return url.slice(0, end);
}
/** Creates a bridge's network over the two URLs; a trailing slash on either is ignored. */
export function createBridgeNetwork(options) {
    const serviceUrl = withoutTrailingSlashes(options.serviceUrl);
    const mailboxUrl = withoutTrailingSlashes(options.mailboxUrl);
    const now = options.now ?? Date.now;
    const fetchOption = options.fetch === undefined ? {} : { fetch: options.fetch };
    const provisioning = createProvisioningClient({ server: serviceUrl, ...fetchOption });
    const directory = createDirectoryClient({ server: serviceUrl, ...fetchOption });
    const { identity } = options;
    const intake = { kind: 'group', groupId: INTAKE_GROUP };
    const collect = (scope) => createCouchMailbox({
        server: mailboxUrl,
        recipientKey: identity.publicKey,
        scope,
        ...fetchOption,
        token: provisioning.tokenSource(identity, {
            role: 'collect',
            recipient: identity.publicKey,
            scope,
        }),
        purge: (receipts) => provisioning.purge(identity, receipts, scope),
    });
    return {
        async publish(patients, offers) {
            const address = addressOf(identity);
            await directory.publish(identity, {
                mailboxKey: toBase64(address.mailboxKey),
                mailboxCertificate: toBase64(address.certificate),
                endpoint: null,
                deposits: [...patients],
                groups: { [INTAKE_GROUP]: [] },
                intake: {
                    group: INTAKE_GROUP,
                    offers: offers
                        .filter((offer) => offer.expiresAt > now())
                        .map((offer) => ({
                        digest: offer.digest,
                        until: new Date(offer.expiresAt).toISOString(),
                        ...(offer.reusable === true ? { reusable: true } : {}),
                    })),
                },
                updatedAt: new Date(now()).toISOString(),
            });
        },
        async addressOf(patient) {
            const key = hexToBytes(patient);
            const record = await directory.lookup(key);
            return {
                identityKey: key,
                mailboxKey: fromBase64(record.mailboxKey),
                certificate: fromBase64(record.mailboxCertificate),
            };
        },
        depositTo(patient) {
            const recipient = hexToBytes(patient);
            const scope = pairScope(identity, { recipient, depositor: identity.publicKey });
            return createCouchMailbox({
                server: mailboxUrl,
                recipientKey: recipient,
                scope,
                fromKey: identity.publicKey,
                ...fetchOption,
                token: provisioning.tokenSource(identity, { role: 'deposit', recipient, scope }),
            });
        },
        inbound(patients) {
            return [
                collect(intake),
                ...patients.map((patient) => collect(pairScope(identity, {
                    recipient: identity.publicKey,
                    depositor: hexToBytes(patient),
                }))),
            ];
        },
    };
}
/** The bridge's key as hex, the way its directory entry and its rows name it. */
export const bridgeKeyOf = (identity) => bytesToHex(identity.publicKey);
