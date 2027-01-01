import { relayAccessToken } from './relay-access.js';
import { environment } from './environment.js';
import { withoutTrailingSlashes } from './server-url.js';
/** Every mode there is; `parseRelayAccessMode` reads anything outside it as the default. */
export const RELAY_ACCESS_MODES = [
    'derived-token',
    'play-integrity',
    'both',
];
/** The current path, and what every build and the relay are until somebody sets the flag. */
export const DEFAULT_RELAY_ACCESS_MODE = 'derived-token';
/** Anything that is not one of the three reads as the default. */
export function parseRelayAccessMode(value) {
    return RELAY_ACCESS_MODES.includes(value)
        ? value
        : DEFAULT_RELAY_ACCESS_MODE;
}
/** The pass's version prefix. The relay routes a token by it (`v1.` is the derived token). */
export const RELAY_PASS_VERSION = 'p1';
const ENDPOINT_ID = /^[0-9a-f]{64}$/;
/**
 * A pass our relay mints: `p1.` with an HMAC (64 hex), or `p2.` signed with Ed25519 (128 hex), which
 * a listed operator's relay checks with public keys (PLAN M58-5; ADR-38 §3, call O3). The phone
 * reads both the same way, and shows only a `p2.` to an operator's relay (PLAN M58-6).
 */
const PASS = /^(?:p1\.([a-z0-9-]{1,16})\.([0-9]{1,12})\.[0-9a-f]{64}|p2\.([a-z0-9-]{1,16})\.([0-9]{1,12})\.[0-9a-f]{128})$/;
/** What Play Integrity accepts as a Classic nonce: base64 web-safe, 16 to 500 characters. */
const NONCE = /^[A-Za-z0-9_-]{16,500}={0,2}$/;
/** A pass's key name and expiry, or null for anything that is not one. The phone never verifies it. */
export function parseRelayPass(token) {
    if (typeof token !== 'string')
        return null;
    const match = PASS.exec(token);
    if (match === null)
        return null;
    return { kid: (match[1] ?? match[3]), expiresAt: Number(match[2] ?? match[4]) };
}
/** An empty in-memory pass cache, for token sources that should share held passes. */
export function createRelayPassCache() {
    return new Map();
}
/** Renew a pass when less than this is left of it. Tunable in `peer-transport-config.ts`. */
export const RELAY_PASS_RENEW_MARGIN_MS = 60 * 60 * 1000;
/**
 * How long not to ask Google again after the relay refused a verdict (403): the device or the
 * binary will not have changed in an hour, and every request spends the project's daily quota.
 */
export const RELAY_PASS_REFUSED_BACKOFF_MS = 24 * 60 * 60 * 1000;
/** How long not to ask Google again after Google Play itself failed or stalled. */
export const RELAY_PASS_INTEGRITY_BACKOFF_MS = 6 * 60 * 60 * 1000;
/**
 * How long not to try again after the relay failed with anything but a refusal (busy, down, slow)
 * once Google Play had answered, or while a held pass still works: the request it spent is gone.
 */
export const RELAY_PASS_RELAY_BACKOFF_MS = 15 * 60 * 1000;
/**
 * How long each step of buying a pass may take: the relay's nonce, Google Play's token, the
 * relay's pass. A Tasks callback that never fires would otherwise hold the bind, and with it the
 * sync run and its mailbox deposit, until the app restarts. Ten seconds covers a Classic request
 * on a cold budget phone (a few seconds) with room; past it the bind falls back exactly as for a
 * refusal. The step's request is aborted with it. Tunable in `peer-transport-config.ts`.
 */
export const RELAY_PASS_STEP_TIMEOUT_MS = 10_000;
/** A step that did not answer in time. Its `code` is what the app logs as the tag. */
export class RelayPassTimeoutError extends Error {
    /** The tag the app logs for this failure. */
    code = 'RELAY_PASS_TIMEOUT';
    /** `what` names the step and `ms` the bound it overran; both go in the message. */
    constructor(what, ms) {
        super(`${what} took longer than ${ms} ms`);
        this.name = 'RelayPassTimeoutError';
    }
}
/**
 * The bind cannot have the relay: `play-integrity` and no pass. Thrown rather than answered as
 * null, so the endpoint does not bind relay-less and get held that way for a whole foreground
 * session; the caller treats it as a failed bind and tries again on the next run.
 */
export class RelayPassUnavailableError extends Error {
    /** The tag the app logs for this failure. */
    code = 'RELAY_PASS_UNAVAILABLE';
    constructor() {
        super('play-integrity and no relay pass');
        this.name = 'RelayPassUnavailableError';
    }
}
/**
 * The same shape as `withTimeout` in `iroh.ts`: a race against a timer that is always cleared,
 * and the step's own request aborted when the timer wins.
 */
async function withTimeout(work, ms, what) {
    const controller = new AbortController();
    let timer;
    const expiry = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new RelayPassTimeoutError(what, ms));
        }, ms);
    });
    try {
        // `Promise.resolve().then` so a step that throws synchronously is a rejection too.
        return await Promise.race([Promise.resolve().then(() => work(controller.signal)), expiry]);
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * The token one endpoint presents to the relay, or null for none. The rule, as ADR-15 states it:
 *
 * - `derived-token`: the derived token, as before. No Play Integrity call, no access route.
 * - `play-integrity`: a pass, or **`RelayPassUnavailableError`**: a bind that cannot have the
 *   relay fails, and the next run tries again, rather than binding relay-less.
 * - `both`: a pass, and the derived token when a pass cannot be had.
 * - **A build that asks for Play Integrity and cannot do it** (no project number, no native
 *   module, no relay) is treated as `derived-token` and says so (`config-fallback`), so a
 *   half-configured build is never worse off than the current path.
 *
 * Google is asked at most once per endpoint at a time (concurrent binds share one request), not
 * again while a held pass is good, and not for 24 hours after the relay refused a verdict, 6 after
 * Google Play failed or a quarter of one after the relay did: every request spends the project's
 * daily quota. **A renewal that fails costs nothing until the pass ends**: the held one is presented.
 */
export function createRelayTokenSource(options) {
    const cache = options.cache ?? createRelayPassCache();
    const store = options.store ?? null;
    const now = options.now ?? (() => environment().now());
    const margin = options.renewMarginMs ?? RELAY_PASS_RENEW_MARGIN_MS;
    const stepMs = options.stepTimeoutMs ?? RELAY_PASS_STEP_TIMEOUT_MS;
    const refusedBackoff = options.refusedBackoffMs ?? RELAY_PASS_REFUSED_BACKOFF_MS;
    const relayBackoff = options.relayBackoffMs ?? RELAY_PASS_RELAY_BACKOFF_MS;
    const relayName = options.relayName ?? '';
    const integrityBackoff = options.integrityBackoffMs ?? RELAY_PASS_INTEGRITY_BACKOFF_MS;
    const emit = options.onEvent ?? (() => { });
    const { integrity, relay, releaseKey } = options;
    const inFlight = new Map();
    const derived = (endpointId) => releaseKey === null ? null : relayAccessToken(releaseKey, endpointId);
    /** A pass could not be had: the derived token under `both`, a failed bind otherwise. */
    const without = (endpointId) => {
        if (options.mode === 'both')
            return derived(endpointId);
        throw new RelayPassUnavailableError();
    };
    const remember = async (endpointId, held) => {
        cache.set(endpointId, held);
        try {
            await store?.save(endpointId, held);
        }
        catch {
            // Best effort: the next launch asks again, which is what happened before there was a store.
        }
    };
    /** What is kept for this endpoint at this relay. */
    const recall = async (endpointId) => {
        const held = await kept(endpointId);
        return held?.relay === relayName ? held : undefined;
    };
    const kept = async (endpointId) => {
        const inMemory = cache.get(endpointId);
        if (inMemory !== undefined || store === null)
            return inMemory;
        try {
            const stored = await store.load(endpointId);
            if (stored !== null)
                cache.set(endpointId, stored);
            return stored ?? undefined;
        }
        catch {
            return undefined;
        }
    };
    const buy = async (endpointId) => {
        const held = await recall(endpointId);
        if (held?.pass != null && held.renewAt > now()) {
            emit({ kind: 'pass-reused' });
            return held.pass;
        }
        /** The held pass while it still works, else what a bind with none gets. */
        const fallBack = () => {
            if (held?.pass == null || held.expiresAt <= now())
                return without(endpointId);
            emit({ kind: 'pass-reused' });
            return held.pass;
        };
        if (held !== undefined && held.backoffUntil > now()) {
            emit({ kind: 'pass-backoff' });
            return fallBack();
        }
        const failed = async (stage, error) => {
            emit({ kind: 'pass-failed', stage, error });
            const refused = stage === 'relay' && error?.status === 403;
            const holds = held?.pass != null && held.expiresAt > now();
            const wait = stage === 'integrity'
                ? integrityBackoff
                : refused
                    ? refusedBackoff
                    : stage === 'relay' || holds
                        ? relayBackoff
                        : 0;
            if (wait > 0) {
                const none = { pass: null, relay: relayName, expiresAt: 0, renewAt: 0 };
                await remember(endpointId, { ...(holds ? held : none), backoffUntil: now() + wait });
            }
            return fallBack();
        };
        let nonce;
        try {
            nonce = await withTimeout((s) => relay.challenge(endpointId, s), stepMs, 'the relay nonce');
            if (!NONCE.test(nonce)) {
                throw new Error('the relay answered with something that is not a nonce');
            }
        }
        catch (error) {
            return failed('challenge', error);
        }
        let integrityToken;
        try {
            integrityToken = await withTimeout(() => integrity(nonce), stepMs, 'the Play Integrity token');
        }
        catch (error) {
            return failed('integrity', error);
        }
        try {
            const grant = await withTimeout((s) => relay.pass({ endpointId, nonce, integrityToken }, s), stepMs, 'the relay pass');
            if (parseRelayPass(grant.pass) === null || !(grant.lifetimeSeconds > 0)) {
                throw new Error('the relay answered with something that is not a pass');
            }
            const lifetime = grant.lifetimeSeconds * 1000;
            await remember(endpointId, {
                pass: grant.pass,
                relay: relayName,
                expiresAt: now() + lifetime,
                renewAt: now() + lifetime - Math.min(margin, lifetime / 2),
                backoffUntil: 0,
            });
            emit({ kind: 'pass-issued' });
            return grant.pass;
        }
        catch (error) {
            return failed('relay', error);
        }
    };
    const source = async (endpointId) => {
        if (options.mode === 'derived-token')
            return derived(endpointId);
        if (integrity === null || relay === null) {
            emit({ kind: 'config-fallback' });
            return derived(endpointId);
        }
        // One request per endpoint at a time: concurrent binds share it.
        const pending = inFlight.get(endpointId);
        if (pending !== undefined)
            return pending;
        const started = buy(endpointId).finally(() => inFlight.delete(endpointId));
        inFlight.set(endpointId, started);
        return started;
    };
    return Object.assign(source, {
        renewAt(endpointId) {
            const held = cache.get(endpointId);
            if (held?.pass == null || held.relay !== relayName)
                return null;
            return Math.min(held.expiresAt, Math.max(held.renewAt, held.backoffUntil));
        },
        forget: (endpointId) => remember(endpointId, {
            pass: null,
            relay: relayName,
            expiresAt: 0,
            renewAt: 0,
            backoffUntil: 0,
        }),
    });
}
/** A refusal from the relay's access routes. `status` is logged as `HTTP_<status>`. */
export class RelayAccessError extends Error {
    /** The HTTP status the relay answered with, or 502 when its answer held no nonce or no pass. */
    status;
    /** `message` is the relay's own error text when it gave one, else the route's path. */
    constructor(status, message) {
        super(message);
        this.name = 'RelayAccessError';
        this.status = status;
    }
}
/**
 * The client of the relay's two access routes. **It names no host** (`check-no-egress.mjs`): the
 * base URL is the relay's, derived in `src/data/peer/endpoint.ts`. A caller's `signal` aborts the
 * request, so a step that timed out does not leave its fetch running.
 */
export function createRelayAccessClient(options) {
    const server = withoutTrailingSlashes(options.server);
    const doFetch = options.fetch ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? RELAY_PASS_STEP_TIMEOUT_MS;
    async function post(path, body, signal) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const onAbort = () => controller.abort();
        if (signal?.aborted === true)
            controller.abort();
        signal?.addEventListener('abort', onAbort);
        try {
            const response = await doFetch(`${server}${path}`, {
                method: 'POST',
                signal: controller.signal,
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify(body),
            });
            let parsed = null;
            try {
                parsed = await response.json();
            }
            catch {
                parsed = null;
            }
            if (!response.ok) {
                const said = parsed?.error;
                throw new RelayAccessError(response.status, typeof said === 'string' ? said : path);
            }
            return (parsed ?? {});
        }
        finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        }
    }
    return {
        async challenge(endpointId, signal) {
            if (!ENDPOINT_ID.test(endpointId))
                throw new Error('an endpoint id is 64 lowercase hex');
            const answer = await post('/access/challenge', { endpoint: endpointId }, signal);
            if (typeof answer.nonce !== 'string')
                throw new RelayAccessError(502, 'no nonce');
            return answer.nonce;
        },
        async pass({ endpointId, nonce, integrityToken }, signal) {
            const answer = await post('/access/pass', { endpoint: endpointId, nonce, token: integrityToken }, signal);
            if (typeof answer.pass !== 'string' || typeof answer.lifetimeSeconds !== 'number') {
                throw new RelayAccessError(502, 'no pass');
            }
            return { pass: answer.pass, lifetimeSeconds: answer.lifetimeSeconds };
        },
    };
}
