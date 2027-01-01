/**
 * An in-memory CouchDB that answers over `fetch`, taken from TApp's server tests, where a client's
 * `CouchClient` and the provisioning service both talk to it, so a test can run the two against one
 * database.
 *
 * What it does like CouchDB:
 *
 * - databases, documents with revisions, `_bulk_docs`, `_changes` with `seq`, `since`, `limit`,
 *   `descending` and `include_docs`, `_local` checkpoints, `_purge` (at most 100 ids, as
 *   `max_document_id_number` defaults), `_security`, and `_find` with an equality selector, `fields`
 *   and `limit`;
 * - **who may do what**: `Basic` credentials named in `adminAuth` are `_admin`; a `Bearer` token
 *   is a JWT whose `_couchdb.roles` claim is read (the signature is not checked here, which is
 *   the one thing a real CouchDB does that this does not);
 *   a non-admin is a member only if one of their roles is in `_security.members.roles`;
 * - **the design document's `validate_doc_update` runs**, as the JavaScript it is, on every write
 *   by a non-admin, so a test tests the function that ships.
 *
 * What it does not do: replication, views, attachments' digests, conflicts beyond "that
 * revision is not the current one".
 */

import { randomUUID } from 'node:crypto';

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  async text() {
    return body === undefined ? '' : JSON.stringify(body);
  },
  async json() {
    return body;
  },
  async arrayBuffer() {
    return new TextEncoder().encode(JSON.stringify(body)).buffer;
  },
});

function claimsOf(authorization) {
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return null;
  const [, payload] = authorization.slice('Bearer '.length).split('.');
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function fakeCouchDb({ adminAuth = 'admin:secret' } = {}) {
  /** @type {Map<string, { docs: Map<string, any>, local: Map<string, any>, security: any, seq: number, log: { seq: number, id: string }[] }>} */
  const dbs = new Map();
  let revCounter = 0;
  const requests = [];

  const userOf = (headers) => {
    const authorization = headers?.authorization ?? headers?.Authorization;
    if (authorization === `Basic ${Buffer.from(adminAuth).toString('base64')}`) {
      return { name: 'admin', roles: ['_admin'] };
    }
    const claims = claimsOf(authorization);
    if (claims === null) return null;
    if (typeof claims.exp === 'number' && claims.exp * 1000 < Date.now()) return null;
    return { name: claims.sub ?? null, roles: Array.isArray(claims['_couchdb.roles']) ? claims['_couchdb.roles'] : [] };
  };

  const isAdmin = (user) => user?.roles.includes('_admin') === true;
  const isMember = (db, user) =>
    isAdmin(user) || (user !== null && (db.security?.members?.roles ?? []).some((role) => user.roles.includes(role)));

  const validate = (db, newDoc, oldDoc, user) => {
    if (isAdmin(user)) return null;
    for (const [id, doc] of db.docs) {
      if (!id.startsWith('_design/') || typeof doc.validate_doc_update !== 'string') continue;
      // The design document's own function, run as CouchDB runs it.
      const fn = new Function(`return (${doc.validate_doc_update});`)();
      try {
        fn(newDoc, oldDoc ?? null, { name: user?.name ?? null, roles: user?.roles ?? [] }, db.security ?? {});
      } catch (thrown) {
        return thrown?.forbidden ?? thrown?.unauthorized ?? String(thrown);
      }
    }
    return null;
  };

  const write = (db, doc, user) => {
    const old = db.docs.get(doc._id);
    if (old !== undefined && doc._rev !== old._rev) return { error: 'conflict', status: 409 };
    if (old === undefined && doc._rev !== undefined && !doc._id.startsWith('_design/')) {
      return { error: 'conflict', status: 409 };
    }
    const refused = doc._id.startsWith('_design/') ? (isAdmin(user) ? null : 'only an admin writes a design document') : validate(db, doc, old, user);
    if (refused !== null) return { error: 'forbidden', reason: refused, status: 403 };
    revCounter += 1;
    const rev = `${(old === undefined ? 0 : Number.parseInt(old._rev, 10)) + 1}-${revCounter.toString(16)}`;
    if (doc._deleted === true) db.docs.delete(doc._id);
    else db.docs.set(doc._id, { ...doc, _rev: rev });
    db.seq += 1;
    db.log.push({ seq: db.seq, id: doc._id, deleted: doc._deleted === true, rev });
    return { id: doc._id, rev, status: 201 };
  };

  async function fetchImpl(url, init = {}) {
    const method = (init.method ?? 'GET').toUpperCase();
    const parsed = new URL(url);
    const body =
      init.body === undefined || init.body === null
        ? undefined
        : typeof init.body === 'string'
          ? JSON.parse(init.body)
          : init.body;
    const user = userOf(init.headers ?? {});
    requests.push({ method, path: parsed.pathname, user: user?.name ?? null });

    const parts = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.length === 0) return json(200, { couchdb: 'Welcome' });
    if (parts.length === 1 && parts[0] === '_all_dbs') {
      return isAdmin(user) ? json(200, [...dbs.keys()].sort()) : json(401, { error: 'unauthorized' });
    }
    const [name, ...rest] = parts;

    if (rest.length === 0) {
      if (method === 'PUT') {
        if (!isAdmin(user)) return json(401, { error: 'unauthorized' });
        if (dbs.has(name)) return json(412, { error: 'file_exists' });
        dbs.set(name, { docs: new Map(), local: new Map(), security: {}, seq: 0, log: [] });
        return json(201, { ok: true });
      }
      if (method === 'DELETE') {
        if (!isAdmin(user)) return json(401, { error: 'unauthorized' });
        dbs.delete(name);
        return json(200, { ok: true });
      }
      const db = dbs.get(name);
      if (db === undefined) return json(404, { error: 'not_found' });
      if (!isMember(db, user)) return json(401, { error: 'unauthorized' });
      return json(200, { db_name: name, doc_count: db.docs.size, update_seq: String(db.seq) });
    }

    const db = dbs.get(name);
    if (db === undefined) return json(404, { error: 'not_found', reason: 'Database does not exist.' });
    const tail = rest.join('/');

    if (tail === '_security') {
      if (method === 'PUT') {
        if (!isAdmin(user)) return json(401, { error: 'unauthorized' });
        db.security = body;
        return json(200, { ok: true });
      }
      return isMember(db, user) ? json(200, db.security) : json(401, { error: 'unauthorized' });
    }

    if (!isMember(db, user)) return json(401, { error: 'unauthorized' });

    if (tail === '_bulk_docs' && method === 'POST') {
      // CouchDB names a document that arrives without an id, as the mailbox's deposits do.
      const results = (body?.docs ?? []).map((given) => {
        const doc = given._id === undefined ? { ...given, _id: randomUUID().replace(/-/g, '') } : given;
        const outcome = write(db, doc, user);
        return outcome.status >= 400
          ? { id: doc._id, error: outcome.error, reason: outcome.reason ?? null }
          : { ok: true, id: outcome.id, rev: outcome.rev };
      });
      return json(201, results);
    }

    if (tail === '_changes') {
      const since = Number.parseInt(parsed.searchParams.get('since') ?? '0', 10) || 0;
      const limit = Number.parseInt(parsed.searchParams.get('limit') ?? '0', 10) || Infinity;
      const includeDocs = parsed.searchParams.get('include_docs') === 'true';
      const descending = parsed.searchParams.get('descending') === 'true';
      const latest = new Map();
      for (const entry of db.log) if (entry.seq > since && !entry.id.startsWith('_local/')) latest.set(entry.id, entry);
      const results = [...latest.values()]
        .sort((a, b) => (descending ? b.seq - a.seq : a.seq - b.seq))
        .slice(0, limit)
        .map((entry) => {
          const doc = db.docs.get(entry.id);
          return {
            seq: String(entry.seq),
            id: entry.id,
            changes: [{ rev: doc?._rev ?? entry.rev }],
            ...(doc === undefined ? { deleted: true } : {}),
            ...(includeDocs ? { doc: doc ?? null } : {}),
          };
        });
      const lastSeq = results.length > 0 ? results[results.length - 1].seq : String(Math.max(since, 0));
      return json(200, { results, last_seq: lastSeq });
    }

    if (tail === '_find' && method === 'POST') {
      const selector = Object.entries(body?.selector ?? {});
      const limit = Number.isInteger(body?.limit) ? body.limit : 25;
      const docs = [...db.docs.values()]
        .filter((doc) => selector.every(([field, value]) => doc[field] === value))
        .slice(0, limit)
        .map((doc) => (Array.isArray(body?.fields) ? Object.fromEntries(body.fields.filter((f) => f in doc).map((f) => [f, doc[f]])) : doc));
      return json(200, { docs });
    }

    if (tail === '_purge' && method === 'POST') {
      if (!isAdmin(user)) return json(401, { error: 'unauthorized', reason: 'only an admin purges' });
      // `max_document_id_number`, 100 by default, as `fake-couch.mjs` also enforces.
      if (Object.keys(body ?? {}).length > 100) return json(400, { error: 'bad_request', reason: 'Exceeds limit' });
      const purged = {};
      for (const [id, revs] of Object.entries(body ?? {})) {
        const doc = db.docs.get(id);
        if (doc !== undefined && revs.includes(doc._rev)) {
          db.docs.delete(id);
          db.log = db.log.filter((entry) => entry.id !== id);
          purged[id] = revs;
        }
      }
      return json(201, { purge_seq: null, purged });
    }

    if (tail.startsWith('_local/')) {
      const id = tail.slice('_local/'.length);
      if (method === 'PUT') {
        db.local.set(id, { ...body, _rev: `0-${Date.now()}` });
        return json(201, { ok: true });
      }
      const doc = db.local.get(id);
      return doc === undefined ? json(404, { error: 'not_found' }) : json(200, doc);
    }

    const id = tail;
    if (method === 'PUT') {
      const outcome = write(db, { ...body, _id: id }, user);
      return outcome.status >= 400 ? json(outcome.status, { error: outcome.error, reason: outcome.reason ?? null }) : json(201, { ok: true, id, rev: outcome.rev });
    }
    if (method === 'DELETE') {
      const rev = parsed.searchParams.get('rev');
      const outcome = write(db, { _id: id, _rev: rev ?? undefined, _deleted: true }, user);
      return outcome.status >= 400 ? json(outcome.status, { error: outcome.error, reason: outcome.reason ?? null }) : json(200, { ok: true, id, rev: outcome.rev });
    }
    const doc = db.docs.get(id);
    return doc === undefined ? json(404, { error: 'not_found', reason: 'missing' }) : json(200, doc);
  }

  return { fetch: fetchImpl, dbs, requests, adminAuth };
}
