import { readFileSync } from 'node:fs';

/** The libraries in groups, as catalogue.json holds them. */
export const GROUPS = JSON.parse(
  readFileSync(new URL('../catalogue.json', import.meta.url), 'utf8'),
).groups;

export const LIBRARIES = GROUPS.flatMap((group) => group.libraries);

export const isCrate = (library) => library.registry === 'crates.io';

/** The library a person means by `peer`, `@cosys/peer` or `piroh`, or undefined. */
export const find = (name) =>
  LIBRARIES.find((l) => l.name === name) ?? LIBRARIES.find((l) => l.name === `@cosys/${name}`);
