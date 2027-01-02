/**
 * Prisma over the tables of versions, for a program that hands its client over. Prisma makes a client from a schema file, so
 * `prismaViews` writes that part of the file from the schema of PrismQL. Nothing of Prisma is loaded here.
 *
 * @module
 */
import type { Schema } from '@cosys/prismql';
import { type Offer } from './user/reads.js';
/**
 * The views of a schema for Prisma's schema file: `HomeVisit` has the versions in force, and `HomeVisitVersions` all of them. Prisma only reads a
 * view, and its migrations leave it alone. Write this to a file beside the one with your generator, which needs `previewFeatures = ["views"]`.
 */
export declare function prismaViews(schema: Schema): string;
/** What is taken of a Prisma client: the part of it for each view. */
export type PrismaReads<S extends Schema, C> = Pick<C, keyof C & ((keyof S & string) | `${keyof S & string}Versions`)>;
/** What `prismaWith` gives. */
export interface PrismaOffer<C> extends Offer {
    readonly gives?: this['schema'] extends infer S extends Schema ? PrismaReads<S, C> : never;
}
/** Offers Prisma, with the program's own client: `offers: { prisma: prismaWith(client) }`. */
export declare function prismaWith<const C extends object>(client: C): PrismaOffer<C>;
