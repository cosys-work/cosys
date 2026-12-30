/**
 * Prisma and Drizzle as typed syntax over one engine, each as its own JSON, held to the schema by the types and
 * again when it runs. What is run is a PrismQL request like any other, so access, commitments and
 * what an answer may claim do not depend on the syntax it was asked in. TypeQL is text, and is answered by
 * PenLog's engine (`typeql.ts`).
 *
 * @module
 */
import { fail, object, RequestError } from '../guard.js';
import { drizzleRequest, } from './drizzle.js';
import { prismaRequest } from './prisma.js';
export * from './typeql.js';
/**
 * Reads a query of any syntax into the PrismQL request it means, or throws a `RequestError`. For one
 * that is known only at run time; `parseRequest` judges the request, as it does every other.
 */
export function requestOf(schema, syntax, query, options = {}) {
    const how = object('options', options, ['asOf', 'versions', 'under', 'asHeld']);
    switch (syntax) {
        case 'prisma':
            return prismaRequest(schema, query, how);
        case 'drizzle':
            return drizzleRequest(schema, query, how);
        default:
            return fail('syntax', `no syntax ${String(syntax)}`);
    }
}
/** Prisma and Drizzle for `key`. */
export function syntaxOf(engine, key) {
    const ask = (syntax) => async (query, options) => {
        let asked;
        try {
            asked = requestOf(engine.schema, syntax, query, options);
        }
        catch (e) {
            if (e instanceof RequestError)
                return { kind: 'refusal', code: 'bad-request', reason: e.message };
            throw e;
        }
        const outcome = await engine.run(key, asked.request);
        return outcome.kind === 'response'
            ? { ...outcome, value: asked.answer(outcome.value) }
            : outcome;
    };
    return {
        prisma: ask('prisma'),
        drizzle: ask('drizzle'),
    };
}
