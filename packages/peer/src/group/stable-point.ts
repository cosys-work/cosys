import type { RosterMember } from './roster.ts';

/**
 * The stable point (ADR-35 §3; PLAN M51-7; moved here with M51-18): the earliest, over the computers on the roster, of the
 * latest clock heard from each. A computer's clock heard is a promise: it stamps no row at or
 * before it again (`repo/timeline.ts` keeps the floor), and the catch-up that carried it also
 * carried every row it held, so no row from a computer on the roster can still arrive below the
 * stable point. Every fold of the desks' rows below it is final on every computer.
 *
 * Computers on the roster only: a phone is not on it, and a row she brings stamped earlier still
 * lands where her clock put it (ADR-35 §3 as built).
 */

export interface Heard {
  /** The clock the other computer promised, in milliseconds. */
  readonly clock: number;
  /** When this computer heard it, by its own wall clock. */
  readonly at: number;
}

export interface StablePoint {
  /** The stable point in milliseconds, or null while a computer on the roster has never been heard. */
  readonly point: number | null;
  /** The computers holding it back: the ones never heard, or else the ones at the earliest clock. */
  readonly waitingFor: readonly { readonly deviceId: string; readonly lastHeardAt: number | null }[];
}

export function stablePoint(members: readonly RosterMember[], self: string, ownClock: number, heard: ReadonlyMap<string, Heard>): StablePoint {
  const active = members.filter((member) => member.retiredAt === null && member.deviceId !== self);
  const never = active.filter((member) => !heard.has(member.deviceId));
  if (never.length > 0) return { point: null, waitingFor: never.map((member) => ({ deviceId: member.deviceId, lastHeardAt: null })) };
  let point = ownClock;
  for (const member of active) point = Math.min(point, heard.get(member.deviceId)!.clock);
  const waitingFor = active.filter((member) => heard.get(member.deviceId)!.clock === point).map((member) => ({ deviceId: member.deviceId, lastHeardAt: heard.get(member.deviceId)!.at }));
  return { point, waitingFor };
}

/** How far behind this computer's clock the stable point is, or null while it waits for a first word. */
export function stableAge(stable: StablePoint, ownClock: number): number | null {
  return stable.point === null ? null : Math.max(0, ownClock - stable.point);
}
