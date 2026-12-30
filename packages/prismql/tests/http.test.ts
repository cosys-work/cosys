import { describe, expect, it } from 'vitest';

import { engineOf } from './engine.test-util.ts';
import { httpHandler, memoryStore, type Access } from '../src/index.ts';

const access: Access = { may: (key, ability) => key === 'ana' || ability === 'read' };
const serve = httpHandler(engineOf(memoryStore(), access), {
  base: '/api',
  maxBytes: 200,
  keyOf: (r) => r.headers.get('x-key'),
});
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  serve(
    new Request(`https://clinic.example/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-key': 'ana', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
const told = async (r: Response) => {
  const o = (await r.json()) as { kind: string; code?: string };
  return [r.status, o.code ?? o.kind];
};

describe('over HTTP', () => {
  it('appends, reads what is settled, and says what an unsettled read waits for', async () => {
    const data = { entity: 'e:1', name: 'Asha' };
    const made = await post('/person/create', { data });
    expect(made.status).toBe(201);
    expect(made.headers.get('cache-control')).toBe('no-store');
    const all = await post('/person/findMany', { versions: 'all' });
    expect(all.status).toBe(200);
    expect(await all.json()).toMatchObject({ standing: 'settled', value: [{ name: 'Asha' }] });
    const now = await post('/person/findMany', '');
    expect(now.status).toBe(409);
    expect(await now.json()).toMatchObject({ kind: 'deferral', needs: 'close' });
    const held = await post('/person/findMany', { asHeld: true });
    expect(await held.json()).toMatchObject({ standing: 'as-held', value: [{ name: 'Asha' }] });
  });

  it('refuses by status, with the reason in the body', async () => {
    const data = { entity: 'e:1', name: 'Asha' };
    expect(await told(await post('/person/create', { data }, { 'x-key': 'bina' }))).toEqual([
      403,
      'not-allowed',
    ]);
    expect(await told(await post('/person/create', {}))).toEqual([400, 'bad-request']);
    expect(await told(await post('/person/create', '{'))).toEqual([400, 'bad-request']);
    expect(await told(await post('/person/delete', { where: { id: 'x' }, request: 'y' }))).toEqual([
      404,
      'not-held',
    ]);
    expect(await told(await post('/person/findMany', 'x'.repeat(201)))).toEqual([413, 'too-long']);
    expect(
      await told(await post('/person/findMany', {}, { 'content-type': 'text/plain' })),
    ).toEqual([415, 'not-json']);
    for (const path of ['/reading/update', '/reading/upsert', '/toString/findMany', '/person'])
      expect(await told(await post(path, {}))).toEqual([404, 'no-such-operation']);
  });

  it('asks who is calling before it reads the body, and takes only a POST', async () => {
    const url = 'https://clinic.example/api/person/findMany';
    const headers = { 'content-type': 'application/json' };
    const asked = await serve(new Request(url, { method: 'POST', headers, body: '{' }));
    expect(await told(asked)).toEqual([401, 'not-signed-in']);
    const got = await serve(new Request(url, { headers }));
    expect(got.headers.get('allow')).toBe('POST');
    expect(await told(got)).toEqual([405, 'not-a-post']);
  });
});
