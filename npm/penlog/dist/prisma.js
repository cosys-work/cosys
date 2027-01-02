/**
 * Prisma over the tables of versions, for a program that hands its client over. Prisma makes a client from a schema file, so
 * `prismaViews` writes that part of the file from the schema of PrismQL. Nothing of Prisma is loaded here.
 *
 * @module
 */
import { columnName, columnsOf } from './user/reads.js';
const TYPES = { string: 'String', number: 'Float', boolean: 'Boolean' };
const capital = (name) => name.charAt(0).toUpperCase() + name.slice(1);
const OWN = [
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
export function prismaViews(schema) {
    const typeOf = (f) => `${TYPES[f.type]}${f.optional ? '?' : ''}`;
    const views = Object.entries(schema).flatMap(([key, m]) => {
        const columns = [...OWN, ...columnsOf(m).map((c) => [c.key, typeOf(c.field)])];
        const lines = columns.map(([name, type]) => {
            const column = columnName(name);
            return `  ${name} ${type}${column === name ? '' : ` @map("${column}")`}`;
        });
        return ['', 'Versions'].map((which) => [
            `view ${capital(key)}${which} {`,
            ...lines,
            '',
            `  @@map("${columnName(key)}${which && '_versions'}")`,
            '}',
        ].join('\n'));
    });
    return `// Made by prismaViews of @cosys/penlog/prisma. Change the schema it is made from.\n\n${views.join('\n\n')}\n`;
}
/** Offers Prisma, with the program's own client: `offers: { prisma: prismaWith(client) }`. */
export function prismaWith(client) {
    return {
        for: (schema) => Object.fromEntries(Object.keys(schema).flatMap((key) => [key, `${key}Versions`].map((name) => {
            const view = client[name];
            if (view === undefined)
                throw new Error(`the Prisma client has no ${name}: write prismaViews to its schema and generate it again`);
            return [name, view];
        }))),
    };
}
