/**
 * A store on any SQL database. There is one body of SQL, three statements and a table definition,
 * and a backend is only the function that runs a statement: `drizzleRunner` and `prismaRunner` are
 * two, and any driver's own query call is another. What an ORM adds of its own (an upsert, an
 * update, a cascade) is therefore out of reach, and `storeLaws` holds for every backend or for none.
 *
 * @module
 */

import { PenError, type Rec, type Relation } from '@cosys/meta';

import { canonicalJson } from './json.ts';
import type { Scan, Store } from './store.ts';

/** The SQL that a store writes. */
export type Dialect = 'sqlite' | 'postgres';

/**
 * Runs one statement. `text` has a `?` for each of `params` in order (SQLite), or `$1`, `$2`, ...
 * (Postgres). `columns` is given for a `select` and names what each row holds, in order: the rows
 * come back as objects under those names. Without it nothing is read back.
 */
export type SqlRunner = (
  text: string,
  params: readonly (string | number)[],
  columns?: readonly string[],
) => Promise<readonly Readonly<Record<string, unknown>>[]>;

/** What a SQL store is given: the dialect, and how to run a statement. */
export interface SqlStoreOptions {
  readonly dialect: Dialect;
  readonly run: SqlRunner;
}

const ROWS = 'prism_records';
const REFS = 'prism_refs';
const COLUMNS = ['id', 'concept', 'author', 'stamp', 'entity', 'refs', 'body'] as const;

/**
 * The two tables, with the pen rule held by the database itself: an `UPDATE` or a `DELETE` on either
 * fails, whichever program sends it. Statements are separate, for a hand-written migration.
 *
 * `prism_refs` is an index over the refs a record already carries, so it can be dropped
 * and rebuilt.
 */
export function ledgerSql(dialect: Dialect): string[] {
  const big = dialect === 'sqlite' ? 'integer' : 'bigint';
  // Text compares by bytes in SQLite; Postgres is told to, so an index serves every lookup alike.
  const text = dialect === 'sqlite' ? 'text' : 'text collate "C"';
  const tables = [
    `create table if not exists ${ROWS} (id ${text} primary key not null, concept ${text} not null, author ${text} not null, stamp ${big} not null, entity ${text} not null, refs text not null, body text not null)`,
    `create index if not exists ${ROWS}_by_concept on ${ROWS} (concept, entity)`,
    `create table if not exists ${REFS} (target ${text} not null, record_id ${text} not null, primary key (target, record_id))`,
  ];
  if (dialect === 'sqlite')
    return [
      ...tables,
      ...[ROWS, REFS].flatMap((t) =>
        ['update', 'delete'].map(
          (verb) =>
            `create trigger if not exists ${t}_no_${verb} before ${verb} on ${t} begin select raise(abort, '${t} is written in pen'); end`,
        ),
      ),
      // SQLite's `insert or replace` removes the old row without firing the delete trigger.
      `create trigger if not exists ${ROWS}_no_replace before insert on ${ROWS} when exists (select 1 from ${ROWS} where id = new.id and (concept, author, stamp, entity, refs, body) is not (new.concept, new.author, new.stamp, new.entity, new.refs, new.body)) begin select raise(abort, '${ROWS} is written in pen'); end`,
    ];
  return [
    ...tables,
    `create or replace function prism_pen() returns trigger language plpgsql as $$ begin raise exception '% is written in pen', tg_table_name; end $$`,
    ...[ROWS, REFS].map(
      (t) =>
        `create or replace trigger ${t}_pen before update or delete or truncate on ${t} for each statement execute function prism_pen()`,
    ),
  ];
}

/** Rows or values in one statement: under SQLite's oldest limit of 999 parameters. */
const BATCH = 100;

const batches = <T>(xs: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(xs.length / BATCH) }, (_, i) =>
    xs.slice(i * BATCH, (i + 1) * BATCH),
  );

const content = (r: Rec): string =>
  canonicalJson([r.concept, r.author, r.stamp, r.entity, r.refs, r.body]);

/** A store over the tables of `ledgerSql`. */
export function sqlStore({ dialect, run }: SqlStoreOptions): Store {
  const mark = (i: number): string => (dialect === 'sqlite' ? '?' : `$${i + 1}`);
  const list = (n: number, from: number): string =>
    Array.from({ length: n }, (_, i) => mark(from + i)).join(', ');

  const insert = async (
    table: string,
    columns: readonly string[],
    rows: readonly (readonly (string | number)[])[],
  ): Promise<void> => {
    for (const part of batches(rows)) {
      const values = part.map((_, i) => `(${list(columns.length, i * columns.length)})`).join(', ');
      await run(
        `insert into ${table} (${columns.join(', ')}) values ${values} on conflict do nothing`,
        part.flat(),
      );
    }
  };

  const select = async (s: Scan): Promise<Rec[]> => {
    const params: string[] = [];
    const within = (column: string, values: readonly string[]): string => {
      const text = `${column} in (${list(values.length, params.length)})`;
      params.push(...values);
      return text;
    };
    const tests = [
      ...(s.concepts ? [within('concept', s.concepts)] : []),
      ...(s.entities ? [within('entity', s.entities)] : []),
      ...(s.ids ? [within('id', s.ids)] : []),
      ...(s.targets
        ? [`id in (select record_id from ${REFS} where ${within('target', s.targets)})`]
        : []),
    ];
    const where = tests.length > 0 ? ` where ${tests.join(' and ')}` : '';
    const rows = await run(`select ${COLUMNS.join(', ')} from ${ROWS}${where}`, params, COLUMNS);
    return rows.map((x) => ({
      id: x['id'] as string,
      concept: x['concept'] as string,
      author: x['author'] as string,
      // A driver gives a 64-bit integer as a number, a bigint or text.
      stamp: Number(x['stamp']),
      entity: x['entity'] as string,
      refs: JSON.parse(x['refs'] as string) as Relation[],
      body: JSON.parse(x['body'] as string) as unknown,
    }));
  };

  /** One scan as several, so that no statement carries more values than a driver takes. */
  const scan = async (s: Scan): Promise<Rec[]> => {
    const keys = (['concepts', 'entities', 'ids', 'targets'] as const).filter((k) => s[k]);
    if (keys.some((k) => s[k]?.length === 0)) return [];
    let parts: Scan[] = [s];
    for (const k of keys)
      parts = parts.flatMap((p) => batches([...new Set(p[k])]).map((xs) => ({ ...p, [k]: xs })));
    const found = new Map<string, Rec>();
    for (const p of parts) for (const r of await select(p)) found.set(r.id, r);
    return [...found.values()];
  };

  return {
    scan,
    // No row is ever changed or removed, so there are as many as before only when they are the same.
    mark: async () => {
      const [row] = await run(`select count(*) as n from ${ROWS}`, [], ['n']);
      return String(row?.['n']);
    },
    append: async (records) => {
      if (records.length === 0) return;
      const mine = new Map<string, Rec>();
      for (const r of records) {
        const other = mine.get(r.id);
        if (other && content(other) !== content(r))
          throw new PenError(`id ${r.id} names two different records`);
        mine.set(r.id, r);
      }
      // Refused before anything is written, so a refused batch leaves nothing behind it.
      const differing = (held: readonly Rec[]): Rec | undefined =>
        held.find((h) => content(h) !== content(mine.get(h.id) as Rec));
      const refuse = (r: Rec): never => {
        throw new PenError(`id ${r.id} already holds a different record`);
      };
      const ids = [...mine.keys()];
      const held = await scan({ ids });
      const clash = differing(held);
      if (clash) refuse(clash);
      const have = new Set(held.map((r) => r.id));
      const fresh = [...mine.values()].filter((r) => !have.has(r.id));
      if (fresh.length === 0) return;
      // The refs first: cut off between the two, the index names a record that is not there yet,
      // which a scan ignores and a retry completes. The other way round, a scan would miss one.
      const links = new Map(
        fresh.flatMap((r) =>
          r.refs.map((x) => [canonicalJson([x.target, r.id]), [x.target, r.id]]),
        ),
      );
      await insert(REFS, ['target', 'record_id'], [...links.values()]);
      const written = insert(
        ROWS,
        COLUMNS,
        fresh.map((r) => [
          r.id,
          r.concept,
          r.author,
          r.stamp,
          r.entity,
          canonicalJson(r.refs),
          canonicalJson(r.body),
        ]),
      );
      const failed = await written.then(
        () => null,
        (e: unknown) => ({ e }),
      );
      // Another writer may have put a different record under one of these ids meanwhile.
      const raced = differing(await scan({ ids: fresh.map((r) => r.id) }));
      if (raced) refuse(raced);
      if (failed) throw failed.e;
    },
  };
}
