/**
 * Drizzle over the tables of versions, for a program that hands Drizzle over. Nothing of Drizzle is loaded here: only its
 * types are named, and its functions are those that the program gives.
 *
 * @module
 */
import { columnName, columnsOf } from './user/reads.js';
/** Offers Drizzle, with the functions of the program's own copy of it: `offers: { drizzle: drizzleWith(sqlite) }`. */
export function drizzleWith(kit) {
    const of = (c) => {
        const { type, optional } = c.field;
        const column = type === 'number'
            ? kit.real(c.name)
            : type === 'boolean'
                ? kit.integer(c.name, { mode: 'boolean' })
                : kit.text(c.name);
        return optional ? column : column.notNull();
    };
    const columns = (m) => ({
        id: kit.text('id').primaryKey(),
        entity: kit.text('entity').notNull(),
        author: kit.text('author').notNull(),
        stamp: kit.integer('stamp').notNull(),
        replacedAt: kit.integer('replaced_at'),
        doubted: kit.integer('doubted', { mode: 'boolean' }).notNull(),
        ...Object.fromEntries(columnsOf(m).map((c) => [c.key, of(c)])),
    });
    return {
        for: (schema) => Object.fromEntries(Object.entries(schema).flatMap(([key, m]) => {
            const name = columnName(key);
            return [
                [key, kit.sqliteView(name, columns(m)).existing()],
                [`${key}Versions`, kit.sqliteTable(`${name}_versions`, columns(m))],
            ];
        })),
    };
}
