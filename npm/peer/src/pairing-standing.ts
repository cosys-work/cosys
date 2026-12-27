/**
 * **Where a pairing stands** (ADR-16 §6 as amended, ADR-18 §4; PLAN M50-7, M30-6's pairing part).
 *
 * A pairing stands once both ends have signed: this side confirmed the code and keeps the peer in
 * its own record, and the peer's signed record lists this side. The side that confirmed first
 * waits until the other's record says so; nothing it sends goes before (the server refuses a
 * deposit the recipient's record does not allow, and the direct path's `identify` applies the same
 * test, ADR-16 §7 rule 3). A share this side ended is ended whatever the other's record says.
 *
 * A typestate in the small: the three states are the only ones a pairing can be in after the
 * code was confirmed, and each caller handles all three.
 */
export type PairingStanding = 'waiting' | 'stands' | 'ended';

export function pairingStanding(input: {
  /** This side's own fold has ended the share. */
  readonly endedHere: boolean;
  /** The peer's signed record lists this side; null when it published none that verifies. */
  readonly listedThere: boolean | null;
}): PairingStanding {
  if (input.endedHere) return 'ended';
  return input.listedThere === true ? 'stands' : 'waiting';
}
