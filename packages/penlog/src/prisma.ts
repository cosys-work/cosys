/**
 * Prisma over the tables of versions, for a program that hands its client over. Prisma makes a client from a schema file, so
 * `prismaViews` writes that part of the file from the schema of PrismQL. Nothing of Prisma is loaded here.
 *
 * @module
 */

import type { Field, Schema } from '@cosys/prismql';

import { columnName, columnsOf, type Offer } from './user/reads.ts';

const TYPES = { string: 'String', number: 'Float', boolean: 'Boolean' } as const;
const capital = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

const OWN: readonly (readonly [key: string, type: string])[] = [
  ['id', 'String'],
  ['entity', 'String'],
  ['author', 'String'],
  ['stamp', 'BigInt'],
  ['replacedAt', 'BigInt?'],
  ['doubted', 'Boolean'],
];

/**
 * The views of a schema for Prisma's schema file: `HomeVisit` has the versions in force, and `HomeVisitVersions` all of them. Prisma only reads a
 * view, and its migrations leave it alone. Write this to a file beside the one with your generator, which needs `previewFeatures = ["views"]`.
 */
export function prismaViews(schema: Schema): string {
  const typeOf = (f: Field): string => `${TYPES[f.type]}${f.optional ? '?' : ''}`;
  const views = Object.entries(schema).flatMap(([key, m]) => {
    const columns = [...OWN, ...columnsOf(m).map((c) => [c.key, typeOf(c.field)] as const)];
    const lines = columns.map(([name, type]) => {
      const column = columnName(name);
      return `  ${name} ${type}${column === name ? '' : ` @map("${column}")`}`;
    });
    return ['', 'Versions'].map((which) =>
      [
        `view ${capital(key)}${which} {`,
        ...lines,
        '',
        `  @@map("${columnName(key)}${which && '_versions'}")`,
        '}',
      ].join('\n'),
    );
  });
  return `// Made by prismaViews of @cosys/penlog/prisma. Change the schema it is made from.\n\n${views.join('\n\n')}\n`;
}

/** What is taken of a Prisma client: the part of it for each view. */
export type PrismaReads<S extends Schema, C> = Pick<
  C,
  keyof C & ((keyof S & string) | `${keyof S & string}Versions`)
>;

/** What `prismaWith` gives. */
export interface PrismaOffer<C> extends Offer {
  readonly gives?: this['schema'] extends infer S extends Schema ? PrismaReads<S, C> : never;
}

/** Offers Prisma, with the program's own client: `offers: { prisma: prismaWith(client) }`. */
export function prismaWith<const C extends object>(client: C): PrismaOffer<C> {
  return {
    for: (schema) =>
      Object.fromEntries(
        Object.keys(schema).flatMap((key) =>
          [key, `${key}Versions`].map((name) => {
            const view = (client as Readonly<Record<string, unknown>>)[name];
            if (view === undefined)
              throw new Error(
                `the Prisma client has no ${name}: write prismaViews to its schema and generate it again`,
              );
            return [name, view];
          }),
        ),
      ),
  };
}
