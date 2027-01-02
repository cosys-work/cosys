/**
 * What a deletion takes out of the latest versions.
 *
 * @module
 */

import { closedRows, type Part } from '../kernel/log.ts';
import { existing } from './table.ts';

interface Told {
  readonly concept: string;
  /** `null` when it cannot be read here. */
  readonly entity: string | null;
  readonly stamp: number;
  readonly refs: readonly { readonly role: string; readonly target: string }[];
}

const targets = (x: Told, role: string): string[] =>
  x.refs.filter((r) => r.role === role).map((r) => r.target);

/**
 * The records among these that are no version in force: those that end another, and those that are ended. An ending
 * counts once the request that it answers is among these too and asks for that record, in whatever order they came.
 * One that names no request, as when a grant is withdrawn, counts at once. PrismQL and the tables of versions say the same.
 */
export function endedIn(all: readonly Part[]): ReadonlySet<string> {
  const told = new Map<string, Told>();
  const enders: string[] = [];
  for (const part of all) {
    const { tile } = part;
    const shut = new Set(closedRows(part.closed));
    for (const at of existing(part).rows) {
      const id = tile.ids[at] as string;
      if (told.has(id)) continue;
      const refs = tile.refs(at);
      const entity = shut.has(at) ? null : (tile.entities[at] as string);
      told.set(id, { concept: tile.concept, entity, stamp: tile.stamps[at] as number, refs });
      if (refs.some((r) => r.role === 'retracts')) enders.push(id);
    }
  }
  const isAbout = (x: Told, old: Told): boolean => x.entity === null || x.entity === old.entity;
  const asksFor = (request: Told | undefined, id: string, old: Told): boolean => {
    if (!request || !isAbout(request, old) || targets(request, 'retracts').length > 0) return false;
    const asked = new Set(targets(request, 'asks'));
    // One that asks for everything and for a record too asks for nothing.
    return asked.has('*') ? asked.size === 1 && old.stamp <= request.stamp : asked.has(id);
  };
  const out = new Set(enders);
  for (const ender of enders) {
    const x = told.get(ender) as Told;
    const requests = targets(x, 'answers');
    for (const id of targets(x, 'retracts')) {
      const old = told.get(id);
      if (old?.concept !== x.concept || !isAbout(x, old)) continue;
      if (requests.length === 0 || requests.some((r) => asksFor(told.get(r), id, old))) out.add(id);
    }
  }
  return out;
}
