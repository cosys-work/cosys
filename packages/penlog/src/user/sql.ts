/**
 * SQL over a log. A query is a view (MAVEN), and its plan says which kind before anything is read:
 *
 * - a free one is answered at once, and no later record takes the answer back. Its rows stay, and a
 *   count, least or greatest in them is a bound that moves one way;
 * - any other waits for a signed close, and says so. Asked for `asHeld`, it gives this device's
 *   answer and names the set of records it was read from; asked `under` a close that counts, it gives
 *   the exact answer over the records that close names.
 *
 * Any engine that makes and runs Substrait plans will do. `@cosys/datafusion` is one. If it can hold
 * columns, a tile's are handed over once and stay with it as long as the tile is in memory.
 *
 * @module
 */

import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { conceptKey, PenError } from '@cosys/meta';
import {
  ATTEST,
  ballotOf,
  canonicalJson,
  COMMITMENT,
  conflicts,
  counting,
  covers,
  scopeOfClose,
  subjectOf,
  type CommitmentBody,
  type HeldCut,
  type Schema,
} from '@cosys/prismql';

import { closedRows, type Lost, type Part, type Ranges, type Readable } from '../kernel/log.ts';
import type { Tile } from '../kernel/tile.ts';
import type { AsHeld, Settled } from './answer.ts';
import { columnsOf, laid, type Laid } from './columns.ts';
import { Following, joined } from './follow.ts';
import type { Pieces } from './files.ts';
import { byThen, frontierIn, readFor } from './frontier.ts';
import { marked } from './marked.ts';
import { mergedFits, Values } from './merged.ts';
import { judge, type Join, type Verdict, type Way } from './plan.ts';
import { gathered, type Derived, type Origin } from './provenance.ts';
import { cutOf, existing, lostIn, only, type Cell, type Column, type Table } from './table.ts';
import type { Hit } from './vectors.ts';
import { boundsOn, brought, isKept, placesIn, rowsOf, rowsOfEach } from './views.ts';
import { leastOf, reached } from './why.ts';

type Tables = Readonly<
  Record<
    string,
    {
      readonly columns: readonly (readonly [string, Column['type']])[];
      readonly rows: readonly (readonly Cell[])[];
    }
  >
>;

/** One row of an answer, by the names of its columns. */
export type SqlRow = Readonly<Record<string, Cell>>;

/** Rows that an engine holds. What it is, is the engine's own affair. */
export type Batch = object;
export interface BatchPart {
  readonly batch: Batch;
  /** Which rows to read. Left out, all are. */
  readonly rows?: Uint32Array;
}

/** What runs the plans: the shape of `@cosys/datafusion`'s engine. */
export interface PlanEngine {
  runSubstrait?(tables: Tables, plan: Uint8Array): Promise<SqlRow[]>;
  produceSubstrait?(tables: Tables, sql: string): Promise<Uint8Array>;
  /** Takes columns in Arrow's layout, for any number of `runBatches`. */
  hold?(rows: number, columns: readonly Laid[]): Batch;
  /** As `runSubstrait`, over what it holds. A table has one batch at least. */
  runBatches?(
    tables: Readonly<Record<string, readonly BatchPart[]>>,
    plan: Uint8Array,
  ): Promise<SqlRow[]>;
}

/** What SQL is asked over: a log, an engine that runs the plans, and the tables a query may name. */
export interface SqlOptions {
  readonly log: Readable;
  readonly engine: PlanEngine;
  readonly tables: Readonly<Record<string, Table>>;
  /** Who may close each concept, for `under`. */
  readonly schema?: Schema;
  /** Where the pieces of large blocks are looked for, for a view of their cells. */
  readonly pieces?: Pieces | readonly Pieces[];
}

/**
 * What one question may add. Without any of these, a query whose answer could be taken back gives a deferral
 * and no rows.
 */
export interface AskOptions {
  /** Answer from the records held here, whatever the query, and name them. */
  readonly asHeld?: boolean;
  /** Answer from exactly the records that the close of this name covers. */
  readonly under?: string;
  /** Only records stamped at or before this. */
  readonly asOf?: number;
  /**
   * What a search found, as a table under a name of your choice, with the columns `id` and `distance`.
   * Read a distance with `cast(distance as double)`. One that is as held needs `asHeld`.
   */
  readonly given?: Readonly<Record<string, Settled<readonly Hit[]> | AsHeld<readonly Hit[]>>>;
}

/**
 * What a question gives: rows with how far they can be trusted to stay, what it waits for, or why it is
 * refused.
 */
export type SqlAnswer =
  | {
      readonly kind: 'response';
      readonly standing: 'settled';
      readonly rows: readonly SqlRow[];
      /** For each column, which way it may still move. Empty under a close: nothing moves. */
      readonly ways: Readonly<Record<string, Way>>;
      /**
       * Redacted records of the tables this read for their content; it only grows. A row stays or came
       * from one of these, and a bound counts none of them.
       */
      readonly redacted: readonly string[];
      /** The same for records whose key moved to another owner and is not held here. */
      readonly moved: readonly string[];
      readonly under?: { readonly subject: string; readonly commitment: string };
    }
  | {
      readonly kind: 'response';
      readonly standing: 'as-held';
      readonly rows: readonly SqlRow[];
      /** The records read from the tables. What a given search read is named by its own cut. */
      readonly cut: HeldCut;
      readonly redacted: readonly string[];
      readonly moved: readonly string[];
    }
  | {
      readonly kind: 'deferral';
      readonly needs: 'close';
      readonly why: string;
      readonly awaits: string;
      /** What a signer could commit to now, through PrismQL's engine over the same log. */
      readonly proposal: Extract<CommitmentBody, { kind: 'close' }>;
    }
  | { readonly kind: 'deferral'; readonly needs: 'records'; readonly missing: readonly string[] }
  /** The records are held, and the keys that open these are not. */
  | { readonly kind: 'deferral'; readonly needs: 'keys'; readonly missing: readonly string[] }
  | { readonly kind: 'refusal'; readonly reason: string };

/** The records behind a row. */
export type Why =
  | {
      readonly kind: 'response';
      /** Together they give the row, and without any one of them they do not. Others may give it too. */
      readonly records: readonly string[];
      /** Who wrote them. Whoever trusts these accepts the row. */
      readonly authors: readonly string[];
    }
  | { readonly kind: 'refusal'; readonly reason: string };

const sha = (text: string | Uint8Array): string =>
  bytesToHex(sha256Bytes(typeof text === 'string' ? new TextEncoder().encode(text) : text));

/** The planner writes the time of asking into the plan, where it reads as any other value. */
const CLOCK =
  /\b(now|today|current_date|current_time|current_timestamp|localtime|localtimestamp)\b/i;

/** Answers and plans kept at hand. */
const KEPT = 256;
/** The column that `derive` adds to each table. */
const MARK = '@record';

/**
 * SQL over the records of a log, as the tables you name. Each plan is judged before it runs, so an answer
 * always says whether a later record could take it back.
 */
export class Sql {
  /** For each plan, the last answer and the tiles it was read from. */
  private readonly answers = new Map<
    string,
    { readonly tiles: ReadonlySet<string>; readonly rows: readonly SqlRow[] }
  >();
  private readonly plans = new Map<string, Promise<Uint8Array>>();
  private readonly shape: string;
  /** What the engine holds of each tile, by the table it is read as. It goes when the tile does. */
  private readonly batches = new WeakMap<Tile, Map<string, Batch>>();
  private readonly none = new Map<string, Batch>();
  /** For each table of merged values, those of the last question. */
  private readonly values = new Map<string, Values>();
  /** Counts the times answers had to be forgotten. */
  private epoch = 0;

  constructor(private readonly o: SqlOptions) {
    for (const [name, table] of Object.entries(o.tables)) mergedFits(name, table);
    this.shape = canonicalJson(o.tables);
    o.log.onLost?.(() => {
      this.epoch++;
      this.answers.clear();
      this.values.clear();
    });
  }

  /** Judges a query without reading a record. */
  async judge(query: string | Uint8Array, given: readonly string[] = []): Promise<Verdict> {
    const plan = await this.planOf(query, given);
    const verdict = judge(plan);
    const moves =
      verdict.standing === 'free' &&
      verdict.reads.find(
        ({ table }) => this.o.tables[table]?.frontier || this.o.tables[table]?.merged,
      );
    if (moves)
      return {
        standing: 'close',
        why: this.o.tables[moves.table]?.merged
          ? `a later record can change what one in ${moves.table} comes to`
          : `a later version can replace one in ${moves.table}`,
        tables: [...new Set(verdict.reads.map((r) => r.table))],
      };
    if (typeof query !== 'string' || verdict.standing === 'close' || !CLOCK.test(query))
      return verdict;
    return {
      standing: 'close',
      why: 'the clock gives another answer each time it is asked',
      tables: [...new Set(verdict.reads.map((r) => r.table))],
    };
  }

  /** Answers SQL, or a Substrait plan made elsewhere. Rows come in no order without an `order by`. */
  async ask(query: string | Uint8Array, options: AskOptions = {}): Promise<SqlAnswer> {
    const given = options.given ?? {};
    const givenNames = Object.keys(given);
    const taken = givenNames.find((n) => Object.hasOwn(this.o.tables, n));
    if (taken !== undefined) throw new Error(`${taken} is a table already`);
    const plan = await this.planOf(query, givenNames);
    const verdict = await this.judge(query, givenNames);
    const named =
      verdict.standing === 'free'
        ? [...new Set(verdict.reads.map((r) => r.table))]
        : verdict.tables.filter((t) => Object.hasOwn(this.o.tables, t) || Object.hasOwn(given, t));
    const names = named.filter((n) => !Object.hasOwn(given, n));
    const found = named.filter((n) => Object.hasOwn(given, n));
    for (const n of names)
      if (!Object.hasOwn(this.o.tables, n)) throw new Error(`no table is named ${n}`);
    const time: Ranges = options.asOf === undefined ? {} : { '@stamp': [null, options.asOf] };

    // The tables read for what their records say. A redaction leaves an answer that needs only which
    // records there are untouched.
    const content = new Set(
      verdict.standing === 'close'
        ? names
        : verdict.reads
            .filter((r) => !Object.hasOwn(given, r.table))
            .filter((r) => this.readsContent(r))
            .map((r) => r.table),
    );

    const loose = found.find((n) => given[n]?.standing === 'as-held');
    if (options.under !== undefined && found.length > 0)
      return { kind: 'refusal', reason: 'a close covers records, and not what a search found' };
    if (loose !== undefined && !options.asHeld)
      return { kind: 'refusal', reason: `${loose} may still change, so ask for this as held` };
    const lost = (held: ReadonlyMap<string, readonly Part[]>): Lost => {
      const all = [lostOf(held, content), ...found.map((n) => given[n] as Lost)];
      const of = (which: 'redacted' | 'moved'): string[] =>
        [...new Set(all.flatMap((x) => x[which]))].sort();
      return { redacted: of('redacted'), moved: of('moved') };
    };
    const hits = Object.fromEntries(found.map((n) => [n, tableOfHits(given[n]?.value ?? [])]));

    if (options.under !== undefined) return this.under(plan, names, options.under, time, content);
    if (verdict.standing === 'free' && loose === undefined) {
      const held = await this.held(names, verdict, time, content);
      const rows =
        (verdict.perTile || (verdict.totals && verdict.reads.length === 1)) && found.length === 0
          ? await this.byNewTiles(plan, names[0] as string, held, verdict)
          : await this.run(plan, held, hits);
      const ways = Object.fromEntries(verdict.columns.map((c) => [c.name, c.way]));
      return {
        kind: 'response',
        standing: 'settled',
        rows,
        ways,
        ...lost(held),
      };
    }
    if (options.asHeld) {
      const held = await this.held(names, null, time, content);
      const latest = names.some((n) => this.o.tables[n]?.frontier);
      const all = latest ? await byThen(this.o.log, undefined, options.asOf) : [];
      const read = latest ? readFor(this.conceptsOf(names), all) : eachOnce(held, content);
      return {
        kind: 'response',
        standing: 'as-held',
        rows: await this.run(plan, this.latest(held, all), hits),
        cut: cutOf(read),
        ...lost(held),
      };
    }
    return this.defer(
      names,
      verdict.standing === 'close' ? verdict.why : 'what a search found may still change',
    );
  }

  /**
   * Follows a free question: each `next()` gives the rows that came or moved since the one before. For a
   * selection, a join and most totals it reads only the new records with the tables they are joined to.
   * Refused as an error for a question that has to be closed, since its rows can be taken back.
   */
  async follow(query: string | Uint8Array): Promise<Following> {
    const plan = await this.planOf(query, []);
    const verdict = await this.judge(query);
    if (verdict.standing !== 'free')
      throw new PenError(`only an answer that stays can be followed: ${verdict.why}`);
    const names = [...new Set(verdict.reads.map((r) => r.table))];
    const none = names.find((n) => !Object.hasOwn(this.o.tables, n));
    if (none !== undefined) throw new PenError(`no table is named ${none}`);
    const content = this.contentOf(verdict);
    return new Following({
      verdict,
      epoch: () => this.epoch,
      held: () => this.held(names, verdict, {}, content),
      lost: (held) => lostOf(held, content),
      run: (parts) => this.run(plan, parts),
    });
  }

  /** The tables a free question reads for what their records say. */
  private contentOf(verdict: Extract<Verdict, { standing: 'free' }>): Set<string> {
    return new Set(verdict.reads.filter((r) => this.readsContent(r)).map((r) => r.table));
  }

  /**
   * The records behind one row of a settled answer: a least set that gives the row by itself. A row with a
   * bound, such as a count, needs as many as the bound says, and more than `most` (100) are refused. The
   * question is asked again for every few records it finds, so ask this of a row and not of each one.
   */
  async why(
    query: string | Uint8Array,
    row: SqlRow,
    options: Pick<AskOptions, 'asOf' | 'given'> & { readonly most?: number } = {},
  ): Promise<Why> {
    const { given = {}, asOf, most = 100 } = options;
    const plan = await this.planOf(query, Object.keys(given));
    const verdict = await this.judge(query, Object.keys(given));
    if (verdict.standing !== 'free')
      return {
        kind: 'refusal',
        reason: `only a row that stays has records behind it: ${verdict.why}`,
      };
    const read = [...new Set(verdict.reads.map((r) => r.table))];
    const names = read.filter((n) => !Object.hasOwn(given, n));
    const loose = read.find((n) => Object.hasOwn(given, n) && given[n]?.standing === 'as-held');
    if (loose !== undefined) return { kind: 'refusal', reason: `${loose} may still change` };
    const content = this.contentOf(verdict);
    const held = await this.held(
      names,
      verdict,
      asOf === undefined ? {} : { '@stamp': [null, asOf] },
      content,
    );
    // One record can be a row of several tables, and is left out of all of them at once.
    const places = new Map<string, { author: string; in: [string, Part, number][] }>();
    for (const [name, parts] of held)
      for (const part of parts)
        for (const at of part.rows) {
          const id = part.tile.ids[at] as string;
          const place = places.get(id) ?? { author: part.tile.authors[at] as string, in: [] };
          place.in.push([name, part, at]);
          places.set(id, place);
        }
    const hits = Object.fromEntries(
      read
        .filter((n) => Object.hasOwn(given, n))
        .map((n) => [n, tableOfHits(given[n]?.value ?? [])]),
    );
    const ways = Object.fromEntries(verdict.columns.map((c) => [c.name, c.way]));
    const enough = async (some: readonly string[]): Promise<boolean> => {
      const rows = new Map(names.map((n) => [n, new Map<Part, number[]>()]));
      for (const id of some)
        for (const [name, part, at] of places.get(id)?.in ?? []) {
          const of = rows.get(name) as Map<Part, number[]>;
          const those = of.get(part);
          if (those) those.push(at);
          else of.set(part, [at]);
        }
      const parts = new Map(
        [...rows].map(([n, of]) => [n, [...of].map(([p, at]) => ({ tile: p.tile, rows: at }))]),
      );
      return reached(row, await this.run(plan, parts, hits), ways);
    };
    const records = await leastOf([...places.keys()].sort(), enough, most);
    if (!records) return { kind: 'refusal', reason: `no ${most} records or fewer give this row` };
    return {
      kind: 'response',
      records: records.sort(),
      authors: [...new Set(records.map((id) => places.get(id)?.author as string))].sort(),
    };
  }

  /**
   * Every way to derive each row of a settled answer: its provenance, which `readAs` reads through any semiring. The engine
   * finds them all at once, by a plan that passes the ids of the records along (`marked`).
   *
   * `where` asks for the rows that hold these values, in columns that are no total. More than `most` (1,000) ways are refused. So is a
   * condition on a total, such as `having count(*) >= 3`: `why` takes those. What a search found names no record here.
   */
  async derive(
    query: string | Uint8Array,
    options: Pick<AskOptions, 'asOf' | 'given'> & {
      readonly where?: SqlRow;
      readonly most?: number;
    } = {},
  ): Promise<Derived | { readonly kind: 'refusal'; readonly reason: string }> {
    const { given = {}, asOf, most = 1000, where = {} } = options;
    const refused = (reason: string) => ({ kind: 'refusal', reason }) as const;
    const plan = await this.planOf(query, Object.keys(given));
    const verdict = await this.judge(query, Object.keys(given));
    if (verdict.standing !== 'free')
      return refused(`only a row that stays has records behind it: ${verdict.why}`);
    const read = [...new Set(verdict.reads.map((r) => r.table))];
    const names = read.filter((n) => !Object.hasOwn(given, n));
    const found = read.filter((n) => Object.hasOwn(given, n));
    const loose = found.find((n) => given[n]?.standing === 'as-held');
    if (loose !== undefined) return refused(`${loose} may still change`);
    const own = new Set(names);
    const way = marked(plan, (n) => own.has(n), { mark: MARK, most: most + 1, where });
    if (typeof way === 'string')
      return refused(`the records behind a row cannot be followed: ${way}`);
    if (new Set(way.columns.map((c) => c.name)).size !== way.columns.length)
      return refused('two columns of the answer have one name');
    const content = this.contentOf(verdict);
    const time: Ranges = asOf === undefined ? {} : { '@stamp': [null, asOf] };
    const held = await this.held(names, verdict, time, content);
    const hits = Object.fromEntries(found.map((n) => [n, tableOfHits(given[n]?.value ?? [])]));
    const rows = await this.run(way.plan, held, hits, true);
    if (rows.length > most)
      return refused(
        `there are more than ${most} ways; ask for fewer rows with where, or for more`,
      );
    const all = gathered(rows, way);
    const named = new Set(all.flatMap((r) => r.ways.flatMap((w) => w.records)));
    const sources = new Map<string, Origin>();
    for (const parts of held.values())
      for (const { tile, rows: those } of parts)
        for (const at of those) {
          const id = tile.ids[at] as string;
          if (!named.has(id)) continue;
          const [author, stamp] = [tile.authors[at] as string, tile.stamps[at] as number];
          sources.set(id, { id, concept: tile.concept, author, stamp });
        }
    const lost = [lostOf(held, content), ...found.map((n) => given[n] as Lost)];
    const of = (which: 'redacted' | 'moved'): string[] =>
      [...new Set(lost.flatMap((x) => x[which]))].sort();
    return {
      kind: 'response',
      standing: 'settled',
      rows: all,
      sources,
      totals: way.columns.flatMap((c) => (c.total ? [c.name] : [])),
      redacted: of('redacted'),
      moved: of('moved'),
    };
  }

  /** Whether a redaction takes something from what is read here, if only how many rows there are. */
  private readsContent({ table, columns }: { table: string; columns: readonly string[] }): boolean {
    const each = this.o.tables[table]?.each;
    return (
      (each !== undefined && each.kind !== 'links') || columns.some((c) => !this.isKept(table, c))
    );
  }

  /** Whether a redaction leaves this column: the record's own fields, but for its entity. */
  private isKept(table: string, column: string): boolean {
    const { columns, each } = this.o.tables[table] ?? {};
    const path = columns?.[column]?.path;
    return path !== undefined && isKept(path, each);
  }

  private planOf(query: string | Uint8Array, given: readonly string[]): Promise<Uint8Array> {
    if (typeof query !== 'string') return Promise.resolve(query);
    const key = JSON.stringify([query, ...[...given].sort()]);
    let plan = this.plans.get(key);
    if (!plan) {
      const { engine, tables } = this.o;
      if (!engine.produceSubstrait) throw new Error('this engine makes no plans');
      const empty = [
        ...Object.keys(tables).map((n) => [n, this.tableOf(n, [])] as const),
        ...given.map((n) => [n, tableOfHits([])] as const),
      ];
      plan = engine.produceSubstrait(Object.fromEntries(empty), query);
      // A plan that names the time of asking is made again each time.
      if (!CLOCK.test(query)) this.plans.set(key, plan);
      if (this.plans.size > KEPT) this.plans.delete(this.plans.keys().next().value as string);
      plan.catch(() => this.plans.delete(key));
    }
    return plan;
  }

  /** A table's columns. Marked, it has one more, with the id of the record. */
  private columnsOf(name: string, mark: boolean): Table['columns'] {
    const { columns } = this.o.tables[name] as Table;
    if (mark && Object.hasOwn(columns, MARK)) throw new Error(`${name} has a column ${MARK}`);
    return mark ? { ...columns, [MARK]: { path: '@id', type: 'text' } } : columns;
  }

  private tableOf(name: string, parts: readonly Part[], mark = false): Tables[string] {
    const { each } = this.o.tables[name] as Table;
    const columns = Object.entries(this.columnsOf(name, mark));
    const defs = columns.map(([, c]) => c);
    return {
      columns: columns.map(([n, c]) => [n, c.type] as const),
      rows: parts.flatMap((p) => rowsOf(p, defs, each)),
    };
  }

  private batchOf(columns: Tables[string]['columns'], rows: Tables[string]['rows']): Batch {
    return (this.o.engine as Required<PlanEngine>).hold(
      rows.length,
      columns.map(([name, type], i) =>
        laid(
          name,
          type,
          rows.map((r) => r[i] ?? null),
        ),
      ),
    );
  }

  private batchesOf(name: string, parts: readonly Part[], mark = false): readonly BatchPart[] {
    const { hold } = this.o.engine as Required<PlanEngine>;
    const { each } = this.o.tables[name] as Table;
    const columns = this.columnsOf(name, mark);
    const as = mark ? `${name} ${MARK}` : name;
    if (parts.length === 0) {
      // Without a row, a batch still says what the columns are.
      const none = this.none.get(as) ?? this.batchOf(this.tableOf(name, [], mark).columns, []);
      this.none.set(as, none);
      return [{ batch: none }];
    }
    return parts.map(({ tile, rows }) => {
      let held = this.batches.get(tile);
      if (!held) this.batches.set(tile, (held = new Map()));
      let batch = held.get(as);
      const all = rowsOfEach(tile, each);
      if (!batch) held.set(as, (batch = hold(all.count, columnsOf(all, columns))));
      return rows.length === tile.count
        ? { batch }
        : { batch, rows: Uint32Array.from(placesIn(all, rows)) };
    });
  }

  private async run(
    plan: Uint8Array,
    parts: ReadonlyMap<string, readonly Part[]>,
    given: Tables = {},
    mark = false,
  ): Promise<readonly SqlRow[]> {
    const { engine } = this.o;
    const own: [string, readonly Part[]][] = [];
    const more: Record<string, Tables[string]> = { ...given };
    for (const [name, those] of parts) {
      const table = this.o.tables[name] as Table;
      if (table.merged) more[name] = this.valuesOf(name, table, those);
      else own.push([name, those]);
    }
    if (engine.hold && engine.runBatches) {
      const held = own.map(([n, ps]) => [n, this.batchesOf(n, ps, mark)] as const);
      const made = Object.entries(more).map(
        ([n, t]) => [n, [{ batch: this.batchOf(t.columns, t.rows) }]] as const,
      );
      return engine.runBatches(Object.fromEntries([...held, ...made]), plan);
    }
    if (!engine.runSubstrait) throw new Error('this engine runs no plans');
    const tables = own.map(([n, ps]) => [n, this.tableOf(n, ps, mark)] as const);
    return engine.runSubstrait({ ...Object.fromEntries(tables), ...more }, plan);
  }

  /** What each entity in these parts comes to, for a table that asks for it. */
  private valuesOf(name: string, table: Table, parts: readonly Part[]): Tables[string] {
    let values = this.values.get(name);
    if (!values) this.values.set(name, (values = new Values(table)));
    return {
      columns: Object.entries(table.columns).map(([n, c]) => [n, c.type] as const),
      rows: values.of(parts),
    };
  }

  /** The tiles each table needs. Bounds the plan puts on a packed number leave tiles out unread. */
  private async held(
    names: readonly string[],
    verdict: Extract<Verdict, { standing: 'free' }> | null,
    time: Ranges,
    content: ReadonlySet<string>,
  ): Promise<Map<string, Part[]>> {
    const out = new Map<string, Part[]>();
    for (const name of names) {
      const { concept, columns, each } = this.o.tables[name] as Table;
      const reads = verdict?.reads.filter((r) => r.table === name) ?? [];
      // Read twice, a table must hold what either reading asks for.
      const bounds = reads.length === 1 ? Object.entries(reads[0]?.bounds ?? {}) : [];
      const ranges: Record<string, readonly [number | null, number | null]> = { ...time };
      for (const [column, [low, high]] of bounds) {
        const at = columns[column];
        const on = at?.type === 'int' ? boundsOn(at.path, each, [low, high]) : null;
        if (!on) continue;
        const [path, [least, most]] = on;
        const [a, b] = ranges[path] ?? [null, null];
        ranges[path] = [
          a === null ? least : least === null ? a : Math.max(a, least),
          b === null ? most : most === null ? b : Math.min(b, most),
        ];
      }
      const parts = await this.o.log.parts([concept], ranges);
      await brought(parts, each, this.o.pieces);
      out.set(
        name,
        parts.map((p) => within(content.has(name) ? p : existing(p), time)),
      );
    }
    return out;
  }

  /** Leaves in each table that asks for it only the latest versions, by what `all` supersedes. */
  private latest(
    held: ReadonlyMap<string, readonly Part[]>,
    all: readonly Part[],
  ): Map<string, readonly Part[]> {
    return new Map(
      [...held].map(([name, parts]) => {
        const which = this.o.tables[name]?.frontier;
        return [name, which ? frontierIn(parts, all, which).parts : parts];
      }),
    );
  }

  /**
   * Tiles never change, so the answer over those asked about before is kept, and only the rest are read. The
   * plan runs once over all that is new, since starting it takes longer than reading a tile.
   */
  private async byNewTiles(
    plan: Uint8Array,
    table: string,
    held: ReadonlyMap<string, readonly Part[]>,
    { totals, columns }: Extract<Verdict, { standing: 'free' }>,
  ): Promise<readonly SqlRow[]> {
    const parts = held.get(table) ?? [];
    // Read in part, for a time asked about or a row another tile gives, a tile is not kept.
    const whole = parts.filter(
      ({ closed, rows, tile }) => rows.length + closedRows(closed).length === tile.count,
    );
    const name = sha(`${sha(plan)} ${this.shape}`);
    const now = new Set(whole.map((p) => p.tile.id));
    const { epoch } = this;
    const kept = this.answers.get(name);
    // After a cut other tiles hold the records, and those of before are not to be counted twice.
    const had = kept && [...kept.tiles].every((id) => now.has(id)) ? kept : null;
    const add = async (
      before: readonly SqlRow[] | undefined,
      these: readonly Part[],
    ): Promise<readonly SqlRow[] | null> => {
      if (before && these.length === 0) return before;
      const came = await this.run(plan, new Map([[table, these]]));
      if (!before) return came;
      if (!totals) return [...before, ...came];
      const joins = columns.map((c, i) => [c.name, totals[i] as Join] as const);
      return joined([before, came], joins);
    };
    const rows = await add(
      had?.rows,
      whole.filter((p) => !had?.tiles.has(p.tile.id)),
    );
    if (rows && whole.length > 0 && epoch === this.epoch) {
      this.answers.delete(name);
      this.answers.set(name, { tiles: now, rows });
      if (this.answers.size > KEPT) this.answers.delete(this.answers.keys().next().value as string);
    }
    const some = parts.filter((p) => !now.has(p.tile.id));
    return (rows && (await add(rows, some))) ?? this.run(plan, held);
  }

  /**
   * Gets ready for the first question, so that nobody waits for it: loads the engine, which can take half
   * a second from a cold disk, and reads the tables into memory. Call it when the app opens.
   */
  async ready(): Promise<void> {
    const names = Object.keys(this.o.tables);
    for (const n of names) {
      const table = this.o.tables[n] as Table;
      const named = `"${n.replaceAll('"', '""')}"`;
      for (const query of [`select * from ${named}`, `select count(*) c from ${named}`])
        await this.run(await this.planOf(query, []), new Map(names.map((x) => [x, []])));
      const parts = await this.o.log.parts([table.concept]);
      if (table.merged) this.valuesOf(n, table, parts);
      else if (this.o.engine.hold) this.batchesOf(n, parts);
      else this.tableOf(n, parts);
    }
  }

  private conceptsOf(names: readonly string[]): string[] {
    return [...new Set(names.map((n) => (this.o.tables[n] as Table).concept))].sort();
  }

  /** What a close of these tables covers. PrismQL calls a concept by its name in the schema. */
  private scopeOf(names: readonly string[]): { concepts: string[]; entities: null } {
    const models = Object.entries(this.o.schema ?? {});
    const named = (key: string): string =>
      models.find(([, m]) => conceptKey(m.concept) === key)?.[0] ?? key;
    return { concepts: this.conceptsOf(names).map(named).sort(), entities: null };
  }

  private async defer(names: readonly string[], why: string, name?: string): Promise<SqlAnswer> {
    const concepts = this.conceptsOf(names);
    const cut = (await this.o.log.parts(concepts))
      .map(existing)
      .flatMap(({ tile, rows }) => rows.map((at) => tile.ids[at] as string))
      .sort();
    // Unnamed, a close is named by what it closes, as PrismQL names it.
    const scope = this.scopeOf(names);
    const proposal = {
      kind: 'close',
      name: name ?? sha(canonicalJson([scope, cut])),
      ...scope,
      cut,
    } as const;
    return { kind: 'deferral', needs: 'close', why, awaits: subjectOf(proposal), proposal };
  }

  private async under(
    plan: Uint8Array,
    names: readonly string[],
    name: string,
    time: Ranges,
    content: ReadonlySet<string>,
  ): Promise<SqlAnswer> {
    const { log, schema } = this.o;
    if (!schema) return { kind: 'refusal', reason: 'no schema says who may close these concepts' };
    const subject = `close:${name}`;
    const records = await log.scan({ concepts: [COMMITMENT, ATTEST] });
    const found = counting(schema, ballotOf(records)).filter((c) => subjectOf(c.body) === subject);
    const first = found[0];
    if (!first) return this.defer(names, `${name} is not closed yet`, name);
    if (found.some((c) => conflicts(c.body, first.body)))
      return {
        kind: 'refusal',
        reason: `two closes named ${name} count, so a signer broke a promise`,
      };
    const body = first.body as Extract<CommitmentBody, { kind: 'close' }>;
    if (!covers(scopeOfClose(body), this.scopeOf(names)))
      return { kind: 'refusal', reason: `${name} closes less than this reads` };
    const parts = await log.partsOf(body.cut);
    const have = new Set(
      parts.map(existing).flatMap(({ tile, rows }) => rows.map((at) => tile.ids[at])),
    );
    const missing = body.cut.filter((id) => !have.has(id));
    if (missing.length > 0) return { kind: 'deferral', needs: 'records', missing };
    const held = new Map(
      names.map((n) => [
        n,
        parts
          .filter((p) => p.tile.concept === (this.o.tables[n] as Table).concept)
          .map((p) => within(content.has(n) ? p : existing(p), time)),
      ]),
    );
    const { redacted } = lostOf(held, content);
    if (redacted.length > 0)
      return {
        kind: 'refusal',
        reason: `${name} covers ${redacted.length} records that were redacted, so it has no exact answer now`,
      };
    const invalid = eachOnce(held, content).flatMap((p) => p.closed?.invalid ?? []).length;
    if (invalid > 0)
      return {
        kind: 'refusal',
        reason: `${name} covers ${invalid} records that do not hold what their concept says, so it has no exact answer`,
      };
    const sealed = eachOnce(held, content).flatMap((p) =>
      [...(p.closed?.sealed ?? []), ...(p.closed?.moved ?? [])].map(
        (at) => p.tile.ids[at] as string,
      ),
    );
    if (sealed.length > 0) return { kind: 'deferral', needs: 'keys', missing: sealed.sort() };
    // The latest of what the close covers, and so for good.
    const rows = await this.run(
      plan,
      this.latest(
        held,
        parts.map((p) => within(p, time)),
      ),
    );
    return {
      kind: 'response',
      standing: 'settled',
      rows,
      ways: {},
      redacted: [],
      moved: [],
      under: { subject, commitment: first.id },
    };
  }
}

const tableOfHits = (hits: readonly Hit[]): Tables[string] => ({
  columns: [
    ['id', 'text'],
    ['distance', 'text'],
  ],
  rows: hits.map((h) => [h.id, String(h.distance)]),
});

/** The parts of these tables, those of one concept read under two names counted once. */
const eachOnce = (
  held: ReadonlyMap<string, readonly Part[]>,
  names: ReadonlySet<string>,
): Part[] => [
  ...new Map(
    [...names].flatMap((n) => held.get(n) ?? []).map((p) => [p.tile.id, p] as const),
  ).values(),
];
const lostOf = (held: ReadonlyMap<string, readonly Part[]>, content: ReadonlySet<string>): Lost =>
  lostIn(eachOnce(held, content));

/** The rows of a part stamped inside the range, if there is one. */
function within(part: Part, time: Ranges): Part {
  const last = time['@stamp']?.[1];
  if (last === undefined || last === null) return part;
  return only(part, (at) => (part.tile.stamps[at] as number) <= last);
}
