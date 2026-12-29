import { type RelayAccessKey } from './relay-access.js';
/**
 * The relay pass: Play Integrity behind a flag, the phone's half (ADR-15 §9 step 3, second
 * amendment of 2026-09-27).
 *
 * The founder's follow-up to the derived token (`relay-access.ts`): a stronger, per-install check,
 * **behind a flag**, with the derived token as the default until the Google side exists; and
 * *"Relay checks it, no Google call."* So the relay does all of it. The phone asks the relay's
 * access routes for a nonce bound to its endpoint id, asks Google Play for a **Classic** integrity
 * token over that nonce (Google Play services on the device, no connection from the app), and
 * trades the token at the relay for a day's **pass**, which it presents where it presented the
 * derived token. The relay decrypts and verifies the token itself (`packages/peer-relay`), and
 * nothing is stored on either side.
 */
/** Which token the phone presents, and which the relay accepts. One switch. */
export type RelayAccessMode = 'derived-token' | 'play-integrity' | 'both';
/** Every mode there is; `parseRelayAccessMode` reads anything outside it as the default. */
export declare const RELAY_ACCESS_MODES: readonly RelayAccessMode[];
/** The current path, and what every build and the relay are until somebody sets the flag. */
export declare const DEFAULT_RELAY_ACCESS_MODE: RelayAccessMode;
/** Anything that is not one of the three reads as the default. */
export declare function parseRelayAccessMode(value: unknown): RelayAccessMode;
/** The pass's version prefix. The relay routes a token by it (`v1.` is the derived token). */
export declare const RELAY_PASS_VERSION = "p1";
/** A pass's key name and expiry, or null for anything that is not one. The phone never verifies it. */
export declare function parseRelayPass(token: unknown): {
    kid: string;
    expiresAt: number;
} | null;
/** Google Play's Classic integrity token over one nonce (`modules/play-integrity`). */
export type IntegrityProvider = (nonce: string) => Promise<string>;
/** The relay's answer to a verdict. */
export interface RelayPassGrant {
    /**
     * The pass itself, presented where the derived token was. Its shape is the one `parseRelayPass`
     * reads.
     */
    readonly pass: string;
    /** Seconds the pass is good for, from now. The phone times it on its own clock from this. */
    readonly lifetimeSeconds: number;
}
/** The relay's two access routes (`createRelayAccessClient`, or a fake). */
export interface RelayAccessRoutes {
    /** Asks the relay for a nonce bound to this endpoint id. */
    challenge(endpointId: string, signal?: AbortSignal): Promise<string>;
    /** Trades Google Play's integrity token over the relay's nonce for a pass. */
    pass(request: {
        readonly endpointId: string;
        readonly nonce: string;
        readonly integrityToken: string;
    }, signal?: AbortSignal): Promise<RelayPassGrant>;
}
/** What happened while choosing a token, for the app's log. Tags only, never a token. */
export type RelayAccessEvent = {
    readonly kind: 'pass-issued';
} | {
    readonly kind: 'pass-reused';
} | {
    readonly kind: 'config-fallback';
} | {
    readonly kind: 'pass-backoff';
} | {
    readonly kind: 'pass-failed';
    readonly stage: 'challenge' | 'integrity' | 'relay';
    readonly error: unknown;
};
/**
 * What is kept per endpoint id: the pass, when to renew it and when it ends, and until when not to
 * ask for another. Times are this phone's clock, in ms.
 */
export interface HeldPass {
    /** The held pass, or null when a failure left none. */
    readonly pass: string | null;
    /** The relay that minted it (`RelayTokenSourceOptions.relayName`). Read at another, it is no pass. */
    readonly relay: string;
    /** When the pass stops working. Good until then, whatever becomes of its renewal. 0 with no pass. */
    readonly expiresAt: number;
    /**
     * When to buy the next pass, in ms on this phone's clock: the pass's lifetime less the renew
     * margin, or half its lifetime when that is shorter. 0 when there is no pass.
     */
    readonly renewAt: number;
    /**
     * Until when not to ask for another, in ms on this phone's clock. 0 when there is no backoff.
     */
    readonly backoffUntil: number;
}
/** Held passes, in memory, for the life of the process. */
export type RelayPassCache = Map<string, HeldPass>;
/** An empty in-memory pass cache, for token sources that should share held passes. */
export declare function createRelayPassCache(): RelayPassCache;
/**
 * Where held passes survive a restart, so a phone asks Google about once a day rather than once
 * per launch: the app keeps them beside the endpoint key (`src/data/peer/relay-pass-store.ts`).
 * Best effort: a store that fails is the same as no store.
 */
export interface RelayPassStore {
    /** The held pass saved for this endpoint id, or null when there is none. */
    load(endpointId: string): Promise<HeldPass | null>;
    /** Keeps the held pass for this endpoint id, replacing the one before it. */
    save(endpointId: string, held: HeldPass): Promise<void>;
}
/** Renew a pass when less than this is left of it. Tunable in `peer-transport-config.ts`. */
export declare const RELAY_PASS_RENEW_MARGIN_MS: number;
/**
 * How long not to ask Google again after the relay refused a verdict (403): the device or the
 * binary will not have changed in an hour, and every request spends the project's daily quota.
 */
export declare const RELAY_PASS_REFUSED_BACKOFF_MS: number;
/** How long not to ask Google again after Google Play itself failed or stalled. */
export declare const RELAY_PASS_INTEGRITY_BACKOFF_MS: number;
/**
 * How long not to try again after the relay failed with anything but a refusal (busy, down, slow)
 * once Google Play had answered, or while a held pass still works: the request it spent is gone.
 */
export declare const RELAY_PASS_RELAY_BACKOFF_MS: number;
/**
 * How long each step of buying a pass may take: the relay's nonce, Google Play's token, the
 * relay's pass. A Tasks callback that never fires would otherwise hold the bind, and with it the
 * sync run and its mailbox deposit, until the app restarts. Ten seconds covers a Classic request
 * on a cold budget phone (a few seconds) with room; past it the bind falls back exactly as for a
 * refusal. The step's request is aborted with it. Tunable in `peer-transport-config.ts`.
 */
export declare const RELAY_PASS_STEP_TIMEOUT_MS = 10000;
/** A step that did not answer in time. Its `code` is what the app logs as the tag. */
export declare class RelayPassTimeoutError extends Error {
    /** The tag the app logs for this failure. */
    readonly code = "RELAY_PASS_TIMEOUT";
    /** `what` names the step and `ms` the bound it overran; both go in the message. */
    constructor(what: string, ms: number);
}
/**
 * The bind cannot have the relay: `play-integrity` and no pass. Thrown rather than answered as
 * null, so the endpoint does not bind relay-less and get held that way for a whole foreground
 * session; the caller treats it as a failed bind and tries again on the next run.
 */
export declare class RelayPassUnavailableError extends Error {
    /** The tag the app logs for this failure. */
    readonly code = "RELAY_PASS_UNAVAILABLE";
    constructor();
}
/**
 * What `createRelayTokenSource` needs: the build's flag, what the build can do, and the tunables.
 */
export interface RelayTokenSourceOptions {
    /** The build's flag. */
    readonly mode: RelayAccessMode;
    /** The derived token's release key, or null when the build carries none. */
    readonly releaseKey: RelayAccessKey | null;
    /** Null where Play Integrity cannot run: no project number in the build, no native module. */
    readonly integrity: IntegrityProvider | null;
    /** Null where the build names no relay. */
    readonly relay: RelayAccessRoutes | null;
    /**
     * Which relay these passes are for, as a name of the caller's (its URL). A pass kept under another
     * name is not presented here. Default empty: one relay, never changed.
     */
    readonly relayName?: string;
    /** Held passes to share with other sources. Default: a fresh cache of its own. */
    readonly cache?: RelayPassCache;
    /** Where held passes survive a restart. Default: none, so a pass lasts as long as the process. */
    readonly store?: RelayPassStore | null;
    /** The clock, in ms. Default `Date.now`. */
    readonly now?: () => number;
    /**
     * Renew a pass when less than this is left of it, in ms. Default `RELAY_PASS_RENEW_MARGIN_MS`.
     */
    readonly renewMarginMs?: number;
    /** Per step: the nonce, Google Play's token, the pass. Default `RELAY_PASS_STEP_TIMEOUT_MS`. */
    readonly stepTimeoutMs?: number;
    /**
     * How long not to ask Google again after the relay refused a verdict (403), in ms. Default
     * `RELAY_PASS_REFUSED_BACKOFF_MS`.
     */
    readonly refusedBackoffMs?: number;
    /**
     * How long not to ask Google again after Google Play failed or stalled, in ms. Default
     * `RELAY_PASS_INTEGRITY_BACKOFF_MS`.
     */
    readonly integrityBackoffMs?: number;
    /** How long not to try again after the relay itself failed, in ms. Default `RELAY_PASS_RELAY_BACKOFF_MS`. */
    readonly relayBackoffMs?: number;
    /** Called with each `RelayAccessEvent`, for the app's log. */
    readonly onEvent?: (event: RelayAccessEvent) => void;
}
/** The source: a token per endpoint id, and when that endpoint's pass should be renewed. */
export interface RelayTokenSource {
    (endpointId: string): Promise<string | null>;
    /**
     * When to ask for this endpoint's token again: when its pass should be renewed, later while a
     * failed renewal backs off, and never past the pass's end. Null when it has no pass.
     */
    renewAt(endpointId: string): number | null;
    /** Drops the held pass and any backoff, for a caller that learns the relay no longer takes it. */
    forget(endpointId: string): Promise<void>;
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
export declare function createRelayTokenSource(options: RelayTokenSourceOptions): RelayTokenSource;
/** A refusal from the relay's access routes. `status` is logged as `HTTP_<status>`. */
export declare class RelayAccessError extends Error {
    /** The HTTP status the relay answered with, or 502 when its answer held no nonce or no pass. */
    readonly status: number;
    /** `message` is the relay's own error text when it gave one, else the route's path. */
    constructor(status: number, message: string);
}
/** What `createRelayAccessClient` needs. */
export interface RelayAccessClientOptions {
    /** The access routes' base URL: the relay's hostname, their port. Configuration, never a constant here. */
    readonly server: string;
    /** Injected so tests need no relay. */
    readonly fetch?: typeof globalThis.fetch;
    /** Its own bound, the same as a step's: `RELAY_PASS_STEP_TIMEOUT_MS`. */
    readonly timeoutMs?: number;
}
/**
 * The client of the relay's two access routes. **It names no host** (`check-no-egress.mjs`): the
 * base URL is the relay's, derived in `src/data/peer/endpoint.ts`. A caller's `signal` aborts the
 * request, so a step that timed out does not leave its fetch running.
 */
export declare function createRelayAccessClient(options: RelayAccessClientOptions): RelayAccessRoutes;
