/**
 * The key of a mailbox, for devices that each have a key of their own. No device is told a secret by hand: one
 * that belongs makes a random key for the mailbox and leaves it there in a **hand-over**, closed to each device that belongs.
 * Once a device is out, the next to sync makes another key and hands it to the rest, and everything from then on is
 * sealed under that one. So a lost phone still opens what it could open, and nothing newer.
 *
 * A hand-over never changes and is never removed. Its keeper sees how many devices it is for and not which. Anyone may
 * leave one, so what a device seals with is only ever a key that somebody who belongs handed on, and that nobody who is
 * out was given.
 *
 * `ring.rs` in the crate writes the same bytes, and `vectors/ring.json` holds both to it.
 *
 * @module
 */
import type { Groups } from './members.js';
import type { StolenKeys } from './stolen.js';
/** One of a person's devices, and who else belongs. */
export interface Device {
    /** The 32-byte Ed25519 secret key that it signs its records with. */
    readonly secret: Uint8Array;
    /** The keys of all devices that belong now, or `null` while that is not known here. `devicesOf` answers it from a group. */
    members(): ReadonlySet<string> | null;
}
/** Who belongs to a group now, less those whose key was reported stolen. `null` while the group is not known here. */
export declare const devicesOf: (groups: Groups, group: string, stolen?: StolenKeys) => Device["members"];
export declare const isHandOver: (name: string) => boolean;
/** What a hand-over says, in hex. */
export interface HandOver {
    readonly by: string;
    readonly to: readonly string[];
    /** The first is the one to seal with. The others only open what was left before. */
    readonly keys: readonly string[];
}
/** The bytes of a hand-over. `once` is 64 random bytes, never used again. */
export declare function writeHandOver(secret: Uint8Array, to: readonly string[], keys: readonly string[], once: Uint8Array): Uint8Array;
/** What a hand-over says to the device with this key, or `null` when it is not for it or says nothing that was signed. */
export declare function readHandOver(secret: Uint8Array, bytes: Uint8Array): HandOver | null;
/** The hand-overs that a device has opened, and the keys they gave it. */
export declare class Ring {
    private readonly device;
    readonly me: string;
    private readonly read;
    constructor(device: Device);
    has(name: string): boolean;
    learn(name: string, bytes: Uint8Array): void;
    names(): string[];
    /** Every key that was handed to this device, in hex. */
    keys(): string[];
    private opened;
    /** Who belongs now, in order, or what to say of this device when it may leave nothing. */
    standing(): readonly string[] | 'waits' | 'out';
    /**
     * The key to seal with from now on, and the hand-over to leave first when some device that belongs still lacks it,
     * or one of the older keys.
     */
    toUse(members: readonly string[]): {
        readonly key: string;
        readonly handOver: {
            readonly name: string;
            readonly bytes: Uint8Array;
        } | null;
    };
}
