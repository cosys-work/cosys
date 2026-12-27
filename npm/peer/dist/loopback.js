import { PeerStreamError, } from './transport.js';
function createChannel() {
    const queue = [];
    let waiting = null;
    let ended = false;
    let failure = null;
    const wake = () => {
        const resume = waiting;
        waiting = null;
        resume?.();
    };
    return {
        push(bytes) {
            if (ended)
                return;
            queue.push(bytes);
            wake();
        },
        end(error) {
            if (ended)
                return;
            ended = true;
            failure = error ?? null;
            wake();
        },
        async *read() {
            for (;;) {
                while (queue.length > 0)
                    yield queue.shift();
                if (ended) {
                    if (failure !== null)
                        throw failure;
                    return;
                }
                await new Promise((resolve) => {
                    waiting = resolve;
                });
            }
        },
    };
}
const keyName = (key) => Array.from(key, (b) => b.toString(16).padStart(2, '0')).join('');
/**
 * A loopback network with the given faults. Dialling a key that has not joined, or one that is
 * offline, rejects with `PeerStreamError`; a cut breaks every live stream with the same error.
 */
export function createLoopbackNetwork(faults = {}) {
    const offline = new Set(faults.offline ?? []);
    const inboxes = new Map();
    const live = new Set();
    let budget = faults.cutAfterBytes ?? null;
    let total = 0;
    const spend = (bytes) => {
        total += bytes;
        if (budget === null)
            return false;
        budget -= bytes;
        if (budget > 0)
            return false;
        budget = null;
        for (const stream of [...live])
            stream.break();
        return true;
    };
    const pair = (local, remote, path) => {
        const toRemote = createChannel();
        const toLocal = createChannel();
        const make = (remoteKey, out, inbound) => ({
            remoteKey,
            path: () => path,
            async send(bytes) {
                out.push(bytes);
                // The cut happens after the bytes are queued, so a stream always breaks part-way
                // through something rather than tidily between two messages.
                spend(bytes.length);
            },
            async finish() {
                out.end();
            },
            receive: () => inbound.read(),
            async close() {
                out.end();
                inbound.end();
            },
        });
        const handle = {
            break() {
                live.delete(handle);
                const error = new PeerStreamError('the connection dropped');
                toRemote.end(error);
                toLocal.end(error);
            },
        };
        live.add(handle);
        return {
            local: make(remote, toRemote, toLocal),
            remote: make(local, toLocal, toRemote),
        };
    };
    return {
        bytes: () => total,
        cutAfter(bytes) {
            budget = bytes;
        },
        setOffline(publicKey, value) {
            const name = keyName(publicKey);
            if (value)
                offline.add(name);
            else
                offline.delete(name);
        },
        join(publicKey, path = 'direct') {
            const name = keyName(publicKey);
            const queue = [];
            let waiting = null;
            inboxes.set(name, {
                path,
                push(stream) {
                    const resume = waiting;
                    waiting = null;
                    if (resume !== null)
                        resume(stream);
                    else
                        queue.push(stream);
                },
            });
            return {
                localKey: publicKey,
                async connect(remoteKey) {
                    const remoteName = keyName(remoteKey);
                    const inbox = inboxes.get(remoteName);
                    if (inbox === undefined)
                        throw new PeerStreamError('no such peer on this network');
                    if (offline.has(name) || offline.has(remoteName)) {
                        throw new PeerStreamError('the peer is not reachable');
                    }
                    const { local, remote } = pair(publicKey, remoteKey, inbox.path);
                    inbox.push(remote);
                    return local;
                },
                async *accept() {
                    for (;;) {
                        if (queue.length > 0) {
                            yield queue.shift();
                            continue;
                        }
                        yield await new Promise((resolve) => {
                            waiting = resolve;
                        });
                    }
                },
                async close() {
                    inboxes.delete(name);
                },
            };
        },
    };
}
