import type { SyncEntry } from './messages.js';
/**
 * **May this key do this here?** (ADR-49 §4, §5)
 *
 * Asked by whoever receives a row, and never only by the app that wrote it. The answer is worked out
 * from signed assertions the receiver holds, and rests on what they say, never on what is missing:
 *
 * - **A person** is a key with a standing `vetted_by` from a directory key the receiver believes,
 *   and the role the act asks for. "No grant says it is an agent" is no reason to accept, since a row
 *   that has not arrived would turn a program into a person.
 * - **An agent** is a key with a standing `agent_for` whose signer is such a person. The grant only
 *   narrows what its signer may do, so a signer without the role gives its agent nothing. An agent is
 *   not vetted, so it can grant nothing either.
 * - **An act that is reserved** (approve, vote, seal, publish) is a person's.
 * - An `agent_for` about a key that is already vetted changes nothing for that key. Otherwise anyone
 *   could silence a reviewer by calling them an agent.
 *
 * A revocation can be late. The receiver therefore gives the assertions as of a cut, such as the
 * rows a decision sealed, with the time `at` of that cut. The same rows and time give the same answer
 * on every device. A revocation that arrives later is a reason to reopen the decision. A revocation
 * with an end date suspends until that date, on its signer's word.
 */
/** The row's fields an assertion is checked from. */
type AssertRow = Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>;
/** What was done, and by which key. The caller has checked that `key` signed it. */
export interface Act {
    /** The key that signed the row, lowercase hex. */
    readonly key: string;
    /** Whether only a person may do it (`reserved` in `@cosys/meta`'s kernel signature). */
    readonly reserved: boolean;
    /** The act's area, from the app's closed list. An agent's grant has to cover it. */
    readonly area: string;
    /** The id of the `agent_for` row an agent's row refers to. A person's row has none. */
    readonly grant?: string;
}
/** What the receiver holds and believes. */
export interface ActContext {
    /** The `assert` rows held as of the cut. Any other row here counts for nothing. */
    readonly assertions: readonly AssertRow[];
    /** The directory keys the receiver believes about who was vetted. */
    readonly directory: readonly string[];
    /**
     * Whether a key holds the role this act asks for on what it is about, such as `reviewer` on one
     * paper. `check` in `@cosys/meta` answers it from grants.
     */
    readonly holdsRole: (key: string) => boolean;
    /** The time of the cut, in epoch milliseconds. */
    readonly at: number;
}
/**
 * Why an act was refused: the key was not vetted and names no grant; it was vetted and lacks the
 * role; the grant it names does not stand, or is not about this key; its signer may not do this
 * itself; the grant does not cover the area; or the act is a person's to do.
 */
export type ActRefusal = 'not_vetted' | 'no_role' | 'no_grant' | 'signer_may_not' | 'area' | 'reserved';
/** Who did it, or why it does not count. `for` is the pseudonym an agent works for. */
export type ActVerdict = {
    readonly as: 'person';
} | {
    readonly as: 'agent';
    readonly for: string;
    readonly grant: string;
} | {
    readonly refused: ActRefusal;
};
/** Whether `act` counts, and as whose. */
export declare function mayAct(act: Act, context: ActContext): ActVerdict;
export {};
