/**
 * What a bridge remembers between runs: the {@link BridgeState} interface, the plain data behind
 * it, and an in-memory store.
 * @module
 */
/** A new, empty state at version 1. */
export function emptyStateData() {
    return {
        version: 1,
        written: {},
        answered: [],
        subjects: {},
        byAssertion: {},
        offers: {},
        former: {},
        owed: {},
        waiting: {},
    };
}
/** A bridge state held in memory only and lost when the process ends; what the tests use. */
export function createMemoryState() {
    return stateOver(emptyStateData(), async () => { });
}
/** A bridge state over `data`, calling `saved` after each change has been made to it. */
export function stateOver(data, saved) {
    const changed = () => saved(data);
    return {
        forget: async (patient, requestId) => {
            const rowIds = requestId === undefined ? [] : [...(data.owed[requestId]?.rowIds ?? [])];
            for (const [origin, entry] of Object.entries(data.written)) {
                if (entry.patient !== patient)
                    continue;
                rowIds.push(...entry.rowIds);
                delete data.written[origin];
            }
            const theirs = new Set([...Object.entries(data.subjects), ...Object.entries(data.former)]
                .filter(([, who]) => who === patient)
                .map(([subject]) => subject));
            for (const subject of theirs) {
                delete data.subjects[subject];
                delete data.former[subject];
            }
            for (const [id, made] of Object.entries(data.byAssertion))
                if (made.patient === patient)
                    delete data.byAssertion[id];
            let deferred = 0;
            for (const [key, held] of Object.entries(data.waiting)) {
                if (held.subject !== undefined && theirs.has(held.subject)) {
                    delete data.waiting[key];
                    deferred += 1;
                }
            }
            if (requestId !== undefined)
                data.owed[requestId] = { patient, rowIds };
            await changed();
            return { rowIds, deferred };
        },
        answered: async (requestId) => data.answered.includes(requestId),
        markAnswered: async (requestId) => {
            if (!data.answered.includes(requestId))
                data.answered.push(requestId);
            delete data.owed[requestId];
            await changed();
        },
        pair: async (subject, patient, assertionId) => {
            data.subjects[subject] = patient;
            delete data.former[subject];
            if (assertionId !== undefined)
                data.byAssertion[assertionId] = { subject, patient };
            await changed();
        },
        unpairByAssertion: async (assertionId, patient) => {
            const made = data.byAssertion[assertionId];
            if (made === undefined || made.patient !== patient)
                return false;
            delete data.byAssertion[assertionId];
            // Two assertions may pair the same subject: it stays paired until the last is revoked.
            const paired = Object.values(data.byAssertion).some((other) => other.subject === made.subject && other.patient === patient);
            if (!paired && data.subjects[made.subject] === patient) {
                delete data.subjects[made.subject];
                data.former[made.subject] = patient;
            }
            await changed();
            return true;
        },
        offerPairing: async (subject, digest, expiresAt, reusable = false) => {
            data.offers[digest] = reusable ? { subject, expiresAt, reusable } : { subject, expiresAt };
            await changed();
        },
        openOffers: async (now) => Object.entries(data.offers)
            .filter(([, offer]) => offer.expiresAt >= now)
            .map(([digest, offer]) => offer.reusable === true
            ? { digest, expiresAt: offer.expiresAt, reusable: true }
            : { digest, expiresAt: offer.expiresAt }),
        patients: async () => [...new Set(Object.values(data.subjects))],
        heardFrom: async () => [
            ...new Set([
                ...Object.values(data.subjects),
                ...Object.values(data.former),
                ...Object.values(data.owed).map((owed) => owed.patient),
            ]),
        ],
        subjects: async () => Object.keys(data.subjects),
        claimOffer: async (subject, digest, now) => {
            const offer = data.offers[digest];
            if (offer === undefined || offer.expiresAt < now)
                return false;
            // An open offer names a protocol and not a subject (`nostr:*`, 2026-10-24): the person's
            // own key is the subject, checked by the bridge's `checkSubject` before it pairs.
            const open = offer.subject.endsWith(':*');
            const fits = open
                ? subject.startsWith(offer.subject.slice(0, -1)) &&
                    subject.length > offer.subject.length - 1
                : offer.subject === subject;
            if (!fits)
                return false;
            if (offer.reusable !== true) {
                delete data.offers[digest];
                await changed();
            }
            return true;
        },
        rowsFor: async (origin) => data.written[origin]?.rowIds,
        remember: async (origin, rowIds, patient) => {
            data.written[origin] = {
                rowIds: [...(data.written[origin]?.rowIds ?? []), ...rowIds],
                patient,
            };
            await changed();
        },
        patientOf: async (subject) => data.subjects[subject],
        deferred: async () => Object.values(data.waiting).map((held) => held.item),
        defer: async (item, _reason, subject) => {
            data.waiting[item.key] = subject === undefined ? { item } : { item, subject };
            await changed();
        },
        undefer: async (key) => {
            delete data.waiting[key];
            await changed();
        },
    };
}
