/**
 * The typed client: Prisma's call shape over the engine, its types read off the schema with no
 * generated files. It builds the same JSON `Engine.run` takes, so a call made here and a request
 * sent over a wire are one language.
 *
 * @module
 */
import { Latest } from './latest.js';
/** The operations of every concept, as `key`. */
export function clientOf(engine, key) {
    return Object.fromEntries(Object.entries(engine.schema).map(([concept, m]) => {
        const ops = [
            'findMany',
            'findUnique',
            'aggregate',
            'groupBy',
            'create',
            ...(m.update ? ['update'] : []),
            ...(m.delete ? ['delete'] : []),
        ];
        const run = (op, args) => engine.run(key, { op, concept, args: args ?? {} });
        return [
            concept,
            {
                ...Object.fromEntries(ops.map((op) => [op, (args) => run(op, args)])),
                ...(m.update && {
                    latest: (args) => new Latest(() => run('findMany', { ...args, asHeld: true }), (changed) => engine.onChange(changed), 
                    // Which records it was read from may change while what it says does not.
                    (answer) => JSON.stringify({ ...answer, cut: undefined })),
                }),
            },
        ];
    }));
}
