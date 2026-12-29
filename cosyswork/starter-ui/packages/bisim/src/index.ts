/**
 * Checks that several systems do the same thing. Each is given the same steps, and after each step an
 * observer must not be able to tell them apart. The first is the one the others are held to.
 *
 * It draws nothing and knows no app, so it can compare two screens, two stores, or your app before and
 * after a change.
 */
export interface System<Step> {
  readonly name: string;
  /** Takes a step, and resolves once everything that follows from it has happened. */
  take(step: Step): Promise<void>;
  /** All that an observer can see now, as plain data. */
  seen(): unknown;
  close?(): void | Promise<void>;
}

export class Difference extends Error {
  constructor(name: string, at: number, step: unknown, expected: unknown, found: unknown) {
    super(`${name} differs ${at < 0 ? 'before the first step' : `after step ${at}, ${JSON.stringify(step)}`}\n${firstDifference(expected, found)}`);
  }
}

/** Takes every step in every system, and throws a `Difference` at the first one that shows. */
export async function bisimulate<Step>(systems: readonly System<Step>[], steps: readonly Step[]): Promise<void> {
  const compare = (at: number) => {
    const [first, ...others] = systems.map((system) => ({ name: system.name, seen: system.seen() }));
    for (const other of others)
      if (JSON.stringify(other.seen) !== JSON.stringify(first!.seen)) throw new Difference(other.name, at, steps[at], first!.seen, other.seen);
  };
  try {
    compare(-1);
    for (const [at, step] of steps.entries()) {
      for (const system of systems) await system.take(step);
      compare(at);
    }
  } finally {
    for (const system of systems) await system.close?.();
  }
}

/**
 * Gives each name that a system made up for itself, such as an id or a key, a number by the order it first
 * appears in. Two systems that did the same thing then look the same, though their ids differ.
 */
export function canonical(value: unknown, isMadeUp: (text: string) => boolean): unknown {
  const names = new Map<string, string>();
  const rename = (one: unknown): unknown => {
    if (typeof one === 'string') {
      if (!isMadeUp(one)) return one;
      if (!names.has(one)) names.set(one, `#${names.size + 1}`);
      return names.get(one);
    }
    if (Array.isArray(one)) return one.map(rename);
    if (one && typeof one === 'object') return Object.fromEntries(Object.entries(one).map(([key, inner]) => [key, rename(inner)]));
    return one;
  };
  return rename(value);
}

function firstDifference(expected: unknown, found: unknown): string {
  const lines = (value: unknown) => JSON.stringify(value, null, 1)?.split('\n') ?? ['nothing'];
  const [left, right] = [lines(expected), lines(found)];
  const at = left.findIndex((line, index) => line !== right[index]);
  const from = Math.max(0, (at < 0 ? left.length : at) - 2);
  return `expected ${left.slice(from, from + 5).join(' ')}\nfound    ${right.slice(from, from + 5).join(' ')}`;
}
