/**
 * The typed client: Prisma's call shape over the engine, its types read off the schema with no
 * generated files. It builds the same JSON `Engine.run` takes, so a call made here and a request
 * sent over a wire are one language.
 *
 * @module
 */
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
        return [
            concept,
            Object.fromEntries(ops.map((op) => [
                op,
                (args) => engine.run(key, { op, concept, args: args ?? {} }),
            ])),
        ];
    }));
}
