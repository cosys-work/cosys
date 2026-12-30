/**
 * Vectors of a log in a table of Postgres, where pgvector finds the nearest by a graph on disk: for
 * vectors that do not fit in memory. The log stays the only source. The table can be dropped and
 * filled again, and only proposes records: each is read from the log and measured there.
 *
 * It holds vectors in the open and no redaction reaches it, so it takes a `Log` and no `SealedLog`.
 * There is none for JSON: one with Postgres's GIN index was no faster than the filters beside the tiles.
 *
 * @module
 */

import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import type { HeldCut } from '@cosys/prismql';

import type { PgRunner } from '../kernel/engine.ts';
import type { Log } from '../kernel/log.ts';
import { superseded, type AsHeld, type Current } from './answer.ts';
import { checked, nearestOf, type Hit, type Metric } from './vectors.ts';

/** The vectors of one length at one path of a concept. */
export interface VectorTable {
  /** Names the table, `pen_near_<name>`: small letters, digits and `_`. */
  readonly name: string;
  readonly concept: string;
  readonly path: string;
  readonly size: number;
  readonly metric?: Metric;
}

/** The longest vector that pgvector's graph takes. */
const LONGEST = 2000;

/** How often a search is made again when the table grew in the middle of it. */
const TRIES = 20;

const OPERATORS = {
  l2: ['<->', 'vector_l2_ops'],
  cosine: ['<=>', 'vector_cosine_ops'],
  dot: ['<#>', 'vector_ip_ops'],
} as const;

function nameOf({ name, size }: VectorTable): string {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) throw new Error(`${name} does not name a table`);
  if (!Number.isSafeInteger(size) || size < 1 || size > LONGEST)
    throw new Error(`${name}: a vector has 1 to ${LONGEST} numbers`);
  return `pen_near_${name}`;
}

/**
 * The table, for a hand-written migration, in a schema on the connection's search path. The server
 * needs pgvector 0.8 or later, and the first statement a role that may add it. The last one makes the
 * graph: for a log that holds much already, run it after the first `follow`, which is far quicker.
 */
export function pgVectorSql(t: VectorTable): string[] {
  const table = nameOf(t);
  const [operator, kind] = OPERATORS[t.metric ?? 'l2'];
  return [
    'create extension if not exists vector',
    // How many rows each tile added. Their sum tells one state of the table from the next.
    `create table if not exists pen_copied (
  what text not null, tile text not null, added bigint not null, primary key (what, tile))`,
    `create table if not exists ${table} (id text collate "C" primary key, v vector(${t.size}))`,
    // A function carries its settings with it, whichever connection of a pool runs it.
    `create or replace function ${table}_of(vector, int) returns table (id text)
language sql stable set hnsw.ef_search = 100 set hnsw.iterative_scan = 'strict_order'
as $$ select t.id from ${table} t where t.v is not null order by t.v ${operator} $1 limit $2 $$`,
    `create index if not exists ${table}_graph on ${table} using hnsw (v ${kind})`,
  ];
}

/** An id as Postgres can hold it, without the one character it has no place for, and back. */
const idIn = (id: string): string =>
  id.includes('\0') || id.startsWith('"') ? JSON.stringify(id) : id;
const idOut = (id: string): string => (id.startsWith('"') ? (JSON.parse(id) as string) : id);

/**
 * Vectors of a plain `Log` copied into Postgres and searched there by pgvector's graph, for more of them than
 * fit in memory. The table can be made again from the log at any time.
 */
export class PgVectors {
  private readonly log: Log;
  private readonly run: PgRunner;
  private readonly of: VectorTable;
  private readonly table: string;
  /** Names what fills the table, so rows made for other vectors are not taken for these. */
  private readonly what: string;
  /** The tiles already copied. */
  private seen: Set<string> | null = null;
  private cut: HeldCut | null = null;

  constructor(options: { readonly log: Log; readonly run: PgRunner; readonly table: VectorTable }) {
    this.log = options.log;
    this.run = options.run;
    this.of = options.table;
    this.table = nameOf(options.table);
    const { concept, path, size } = options.table;
    this.what = JSON.stringify([this.table, concept, path, size]);
  }

  /**
   * Copies what the log has and the table lacks. Each tile is one statement, so it can stop halfway,
   * and several programs can do it at once. Every search does it first.
   */
  async follow(): Promise<void> {
    const { concept, path, size } = this.of;
    this.seen ??= new Set(
      (await this.run('select tile from pen_copied where what = $1', [this.what])).map(
        (r) => r['tile'] as string,
      ),
    );
    for await (const { tile, rows } of this.log.unread(this.seen, [concept])) {
      await this.run(
        // Every record gets a row, also one without such a vector, since a cut names them all. They are
        // sorted, so that two programs that copy at once take their locks in one order.
        `with r as (
  insert into ${this.table} (id, v) select id, nullif(v, '')::vector
  from unnest($3::text[], $4::text[]) as x (id, v)
  order by id collate "C" on conflict do nothing returning 1)
insert into pen_copied (what, tile, added)
select $1, $2, (select count(*) from r) on conflict do nothing`,
        [
          this.what,
          tile.id,
          rows.map((at) => idIn(tile.ids[at] as string)),
          rows.map((at) => {
            const cells = Array.from(tile.cells(path, at) ?? []);
            // pgvector keeps 32-bit numbers, and refuses one too large for that.
            const fits =
              cells.length === size && cells.every((x) => Number.isFinite(Math.fround(x)));
            return fits ? JSON.stringify(cells) : '';
          }),
        ],
      );
      this.seen.add(tile.id);
    }
  }

  /**
   * The `k` nearest, by the graph. It can miss one, as `nearest` can with `measure`, and finds no
   * vector with a number too large for 32 bits. The distances are measured here, in full. With `current`
   * it looks further until `k` are found that nothing supersedes.
   */
  async nearest(
    q: { readonly to: ArrayLike<number>; readonly k: number } & Pick<Current, 'current'>,
  ): Promise<AsHeld<Hit[]>> {
    checked(q.to);
    if (q.to.length !== this.of.size)
      throw new Error(`${this.of.name} holds vectors of ${this.of.size} numbers`);
    if (!Number.isSafeInteger(q.k) || q.k < 1) throw new Error('k is a whole number above zero');
    await this.follow();
    const oldOnes = (): Promise<ReadonlySet<string>> =>
      q.current ? superseded(this.log, this.of.concept) : Promise.resolve(new Set<string>());
    let most = q.k;
    for (let left = TRIES; left > 0; left--) {
      const old = await oldOnes();
      // The count is from the same moment as what was found, so the cut names what was searched.
      const rows = await this.run(
        `select id, null as size from ${this.table}_of($1::vector, $2::int)
union all select null, sum(added)::text from pen_copied where what = $3`,
        [JSON.stringify(Array.from(q.to)), String(most), this.what],
      );
      const cut = await this.cutAt(Number(rows.find((r) => r['id'] === null)?.['size'] ?? 0));
      if (!cut) continue; // Another program added more in between, so it is searched again.
      const found = rows.flatMap((r) => (r['id'] === null ? [] : [idOut(r['id'] as string)]));
      const now = found.filter((id) => !old.has(id));
      if (now.length < q.k && found.length === most) {
        // Some of the likeliest are out of date. Each look is four times as far, so there are few.
        most *= 4;
        left++;
        continue;
      }
      // A correction that came in the middle would be in the cut and not in the answer.
      if (q.current && (await oldOnes()).size !== old.size) continue;
      const parts = await this.log.partsOf(now);
      const value = nearestOf(parts, { ...this.of, to: q.to }, q.k);
      return {
        standing: 'as-held',
        value: value.map(({ id, distance }) => ({ id, distance })),
        cut,
        redacted: [],
        moved: [],
      };
    }
    throw new Error(
      `${this.table} has rows of its own, or keeps growing: drop it with its rows of pen_copied if it was made for other vectors`,
    );
  }

  /** The name of the records in the table when it has `size` rows, or `null` when it has more by now. */
  private async cutAt(size: number): Promise<HeldCut | null> {
    if (this.cut?.size === size) return this.cut;
    const rows = await this.run(`select id from ${this.table}`, []);
    if (rows.length !== size) return null;
    const ids = rows.map((r) => idOut(r['id'] as string)).sort();
    const digest = bytesToHex(sha256Bytes(new TextEncoder().encode(ids.join('\n'))));
    return (this.cut = { size, digest });
  }
}
