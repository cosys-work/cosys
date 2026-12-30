/**
 * A schema as the door of a sealed log. PenLog asks for a function that reads what is in each record, and a schema already
 * says that, so `PenLog.open({ ..., content: contentOf(schema) })` holds both to one definition.
 *
 * @module
 */
import { conceptKey } from '@cosys/meta';
import { RequestError } from './request.js';
import { bodyRefusal } from './schema.js';
/** Reads what a record of this schema holds. It throws for what does not fit, and gives `null` for another concept. */
export function contentOf(schema) {
    const models = new Map(Object.values(schema).map((m) => [conceptKey(m.concept), m]));
    return (concept, { entity, body }) => {
        const m = models.get(concept);
        if (!m)
            return null;
        if (typeof entity !== 'string' || entity === '')
            throw new RequestError('entity', 'names nothing');
        // A record that ends another has no body, and only what may be deleted is ended. The log checks that it names a request.
        const why = body === null && m.delete ? null : bodyRefusal(m, body);
        if (why)
            throw new RequestError('body', why);
        return { entity, body };
    };
}
