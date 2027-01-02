/**
 * Which queries only grow. SQL arrives here as a Substrait plan, whoever wrote it, and is judged
 * operator by operator (Complete CALM): a plan built from selection, projection, join, union and
 * distinct is a natural transformation from sets of records to sets of rows that keeps inclusion, so
 * no later record takes a row back. A count, a least or a greatest only moves one way, so it is a
 * bound. Everything else depends on a record that is not there, and needs a signed close.
 *
 * The judge fails closed: an operator, field, function or expression not listed here is not free.
 *
 * @module
 */

/** How a column may change as records arrive: not at all, only up, or only down. */
export type Way = 'fixed' | 'up' | 'down';

/** Counts are added up, and of the greatest or least the greatest or least is kept. */
export type Join = 'key' | 'sum' | 'max' | 'min';

/** What `judge` says of a plan: that its answer only grows, or that it needs a close, and why. */
export type Verdict =
  | {
      readonly standing: 'free';
      /** One for each column of the answer, with its name where the plan gives one. */
      readonly columns: readonly { readonly name: string; readonly way: Way }[];
      readonly reads: readonly Read[];
      /** Each row comes from one row of one table, so tiles can be answered one by one. */
      readonly perTile: boolean;
      /**
       * No row comes from two rows of one table, and each comes from one of every table: a selection, a
       * projection or a join. So what new records add is the same plan over them and the rest of the tables.
       */
      readonly linear: boolean;
      /**
       * Set for totals of such rows: how each column of the totals of some of the rows is joined into the
       * whole. Rows with the same keys become one.
       */
      readonly totals: readonly Join[] | null;
    }
  | { readonly standing: 'close'; readonly why: string; readonly tables: readonly string[] };

/** What a plan reads of one table. */
export interface Read {
  readonly table: string;
  /** Every column the plan reads of it, for a condition or for the answer. */
  readonly columns: readonly string[];
  /** Whole-number bounds the plan puts on a column it reads: tiles outside them hold no answer. */
  readonly bounds: Readonly<Record<string, readonly [low: number | null, high: number | null]>>;
}

// Protocol buffers, as far as a plan needs them.

export type Field = {
  readonly no: number;
  readonly bytes: Uint8Array | null;
  readonly int: bigint;
};

export class NotFree extends Error {}
export const no = (why: string): never => {
  throw new NotFree(why);
};

export function fields(b: Uint8Array): Field[] {
  const out: Field[] = [];
  let at = 0;
  const varint = (): bigint => {
    let v = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const x = b[at++];
      if (x === undefined) return no('the plan is cut short');
      v |= BigInt(x & 127) << shift;
      if (x < 128) return v;
    }
    return no('the plan is malformed');
  };
  const take = (n: number): Uint8Array => {
    if (n > b.length - at) return no('the plan is cut short');
    at += n;
    return b.subarray(at - n, at);
  };
  while (at < b.length) {
    const tag = Number(varint());
    const no_ = tag >>> 3;
    switch (tag & 7) {
      case 0:
        out.push({ no: no_, bytes: null, int: varint() });
        break;
      case 1:
        out.push({ no: no_, bytes: take(8), int: 0n });
        break;
      case 2:
        out.push({ no: no_, bytes: take(Number(varint())), int: 0n });
        break;
      case 5:
        out.push({ no: no_, bytes: take(4), int: 0n });
        break;
      default:
        no('the plan is malformed');
    }
  }
  return out;
}

/** A message whose every field is one of `known`; a field not known may change what it means. */
export class Message {
  readonly all: readonly Field[];
  constructor(bytes: Uint8Array, what: string, known: readonly number[]) {
    this.all = fields(bytes);
    const odd = this.all.find((f) => !known.includes(f.no));
    if (odd) no(`${what} has a part ${odd.no} that is not judged`);
  }
  many(n: number): Uint8Array[] {
    return this.all.flatMap((f) => (f.no === n && f.bytes ? [f.bytes] : []));
  }
  maybe(n: number): Uint8Array | undefined {
    const found = this.many(n);
    if (found.length > 1) no('the plan repeats a part');
    return found[0];
  }
  one(n: number, what: string): Uint8Array {
    return this.maybe(n) ?? no(`the plan has no ${what}`);
  }
  int(n: number): number {
    const found = this.all.filter((f) => f.no === n);
    return Number(found[found.length - 1]?.int ?? 0n);
  }
  /** Repeated whole numbers, packed or not. */
  ints(n: number): number[] {
    return this.all.flatMap((f) => {
      if (f.no !== n) return [];
      if (!f.bytes) return [Number(f.int)];
      const out: number[] = [];
      let v = 0;
      let shift = 1;
      for (const x of f.bytes) {
        v += (x & 127) * shift;
        shift *= 128;
        if (x < 128) {
          out.push(v);
          v = 0;
          shift = 1;
        }
      }
      return out;
    });
  }
}

export const text = (b: Uint8Array): string => new TextDecoder().decode(b);

// Expressions.

/** Functions of one row's own values: the same row gives the same value on every device, for ever. */
const OF_ONE_ROW = new Set(
  `and or not equal not_equal lt lte gt gte is_null is_not_null is_true is_false is_not_true
   is_not_false is_distinct_from is_not_distinct_from between coalesce nullif add subtract multiply
   divide modulus negate negative abs sign ceil floor round trunc power sqrt least greatest like ilike
   not_like starts_with ends_with contains strpos position lower upper trim btrim ltrim rtrim concat
   concat_ws substring substr left right replace split_part reverse char_length character_length
   octet_length length`.split(/\s+/),
);

/** `mixed` moves in no one way. */
type Tag = Way | 'mixed';
const both = (a: Tag, b: Tag): Tag => (a === b || b === 'fixed' ? a : a === 'fixed' ? b : 'mixed');
const flip = (t: Tag): Tag => (t === 'up' ? 'down' : t === 'down' ? 'up' : t);

type Functions = ReadonlyMap<number, string>;

/**
 * How an expression changes. A condition that is `up` turns true and stays true: `count(*) >= 3`.
 * Nulls keep to this, since a condition that is null is one that has not been met.
 */
function tagOf(expr: Uint8Array, columns: readonly Tag[], fns: Functions): Tag {
  const [kind, more] = fields(expr);
  if (!kind?.bytes || more) return no('an expression that is not judged');
  const inner = kind.bytes;
  const of = (e: Uint8Array): Tag => tagOf(e, columns, fns);
  const fixed = (parts: readonly Uint8Array[]): Tag =>
    parts.every((p) => of(p) === 'fixed') ? 'fixed' : 'mixed';
  switch (kind.no) {
    case 1:
      return 'fixed';
    case 2:
      return columns[fieldOf(inner)] ?? no('a column that is not there');
    case 3: {
      const f = new Message(inner, 'a function', [1, 3, 4, 5]);
      const name = fns.get(f.int(1)) ?? no('a function that is not named');
      if (!OF_ONE_ROW.has(name)) return no(`${name}() is not a function of the row alone`);
      const args = f.many(4).map((a) => new Message(a, 'an argument', [3]).one(3, 'argument'));
      const tags = args.map(of);
      if (tags.every((t) => t === 'fixed')) return 'fixed';
      const [a, b] = tags as [Tag, Tag | undefined];
      if (name === 'and' || name === 'or') return tags.reduce(both);
      if (name === 'not') return flip(a);
      if ((name === 'gt' || name === 'gte') && b) return both(a, flip(b));
      if ((name === 'lt' || name === 'lte') && b) return both(flip(a), b);
      return 'mixed';
    }
    case 6: {
      const c = new Message(inner, 'a case', [1, 2]);
      const clauses = c.many(1).map((x) => new Message(x, 'a case', [1, 2]));
      return fixed([...clauses.flatMap((x) => [...x.many(1), ...x.many(2)]), ...c.many(2)]);
    }
    case 7: {
      const c = new Message(inner, 'a switch', [1, 2, 3]);
      const clauses = c.many(1).map((x) => new Message(x, 'a switch', [1, 2]));
      return fixed([...clauses.flatMap((x) => x.many(2)), ...c.many(2), ...c.many(3)]);
    }
    case 8: {
      const c = new Message(inner, 'a list', [1, 2]);
      return fixed([...c.many(1), ...c.many(2)]);
    }
    case 11:
      return fixed([new Message(inner, 'a cast', [1, 2, 3]).one(2, 'cast')]);
    case 5:
      return no('a window reads rows that may still arrive');
    case 12:
      return no('a subquery is read as a whole, and its answer can still change');
    default:
      return no('an expression that is not judged');
  }
}

/** The column a plain field reference names. */
export function fieldOf(selection: Uint8Array): number {
  const s = new Message(selection, 'a column', [1, 4]);
  if (s.many(4).length !== 1) return no('a column of an outer query');
  const segment = new Message(s.one(1, 'column'), 'a column', [2]);
  return new Message(segment.one(2, 'column'), 'a part of a column', [1]).int(1);
}

/** The column that an expression is, or `null` when it is anything more. */
export function plainColumn(expr: Uint8Array): number | null {
  const [kind, more] = fields(expr);
  return kind?.no === 2 && kind.bytes && !more ? fieldOf(kind.bytes) : null;
}

/** `column >= 3` and its kin at the top of a filter, joined by `and`. */
function boundsOf(expr: Uint8Array, names: readonly string[], fns: Functions, into: Bounds): void {
  const [f] = fields(expr);
  if (f?.no !== 3 || !f.bytes) return;
  const call = new Message(f.bytes, 'a function', [1, 3, 4, 5]);
  const name = fns.get(call.int(1));
  const args = call.many(4).map((a) => fields(a)[0]?.bytes ?? new Uint8Array(0));
  if (name === 'and') return args.forEach((a) => boundsOf(a, names, fns, into));
  if (args.length !== 2) return;
  const [left, right] = args.map((a) => fields(a)[0]) as [Field?, Field?];
  const swapped = left?.no === 1;
  const [column, literal] = swapped ? [right, left] : [left, right];
  if (column?.no !== 2 || literal?.no !== 1 || !column.bytes || !literal.bytes) return;
  const lit = fields(literal.bytes).find((x) => [2, 3, 5, 7].includes(x.no) && !x.bytes);
  const value = lit && Number(BigInt.asIntN(64, lit.int));
  const at = names[fieldOf(column.bytes)];
  if (value === undefined || !Number.isSafeInteger(value) || at === undefined) return;
  const way =
    name === 'equal'
      ? '='
      : name === 'gt' || name === 'gte'
        ? '>'
        : name === 'lt' || name === 'lte'
          ? '<'
          : '';
  const [low, high] = into[at] ?? [null, null];
  const least = way === '=' || way === (swapped ? '<' : '>');
  const most = way === '=' || way === (swapped ? '>' : '<');
  if (!least && !most) return;
  into[at] = [
    least ? Math.max(low ?? -Infinity, value) : low,
    most ? Math.min(high ?? Infinity, value) : high,
  ];
}
type Bounds = Record<string, readonly [number | null, number | null]>;

// Relations.

interface Judged {
  readonly tags: readonly Tag[];
  /** Set while the rows are still those of one table: its columns, and where to note bounds. */
  readonly source: { readonly names: readonly string[]; readonly bounds: Bounds } | null;
  /** Whether each row still comes from one row of every table read. */
  readonly linear: boolean;
  /** Set while the rows are still the totals of such rows: a key's number, or `null` for any other column. */
  readonly joins?: {
    readonly all: readonly (Join | number | null)[];
    readonly keys: number;
  } | null;
}

class Judge {
  readonly reads: { table: string; columns: string[]; bounds: Bounds }[] = [];
  perTile = true;
  constructor(private readonly fns: Functions) {}

  private emit(m: Message, out: Judged): Judged {
    const common = m.maybe(1);
    const emit = common && new Message(common, 'an output', [1, 2, 3]).maybe(2);
    if (!emit) return out;
    const map = new Message(emit, 'an output', [1]).ints(1);
    const pick = <T>(xs: readonly T[]): T[] =>
      map.map((i) => xs[i] ?? no('a column that is not there'));
    return {
      linear: out.linear,
      tags: pick(out.tags),
      source: out.source && { names: pick(out.source.names), bounds: out.source.bounds },
      joins: out.joins ? { ...out.joins, all: map.map((i) => out.joins?.all[i] ?? null) } : null,
    };
  }

  private condition(expr: Uint8Array, tags: readonly Tag[]): void {
    const t = tagOf(expr, tags, this.fns);
    if (t !== 'fixed' && t !== 'up') no('a condition that a later record can turn false');
  }

  private allFixed(tags: readonly Tag[], what: string): void {
    if (tags.some((t) => t !== 'fixed')) no(`${what} over a count that can still change`);
  }

  rel(bytes: Uint8Array): Judged {
    const [kind, more] = fields(bytes);
    if (!kind?.bytes || more) return no('an operator that is not judged');
    const b = kind.bytes;
    switch (kind.no) {
      case 1:
        return this.read(b);
      case 2: {
        const m = new Message(b, 'a filter', [1, 2, 3]);
        const input = this.rel(m.one(2, 'input'));
        const condition = m.one(3, 'condition');
        this.condition(condition, input.tags);
        if (input.source) boundsOf(condition, input.source.names, this.fns, input.source.bounds);
        return this.emit(m, { ...input, joins: null });
      }
      case 3:
        return no('LIMIT keeps the first rows, and an earlier one may still arrive');
      case 4:
        return this.aggregate(b);
      case 5: {
        const m = new Message(b, 'a sort', [1, 2, 3]);
        const input = this.rel(m.one(2, 'input'));
        this.perTile = false;
        return this.emit(m, { tags: input.tags, source: null, linear: input.linear });
      }
      case 6: {
        const m = new Message(b, 'a join', [1, 2, 3, 4, 5, 6]);
        this.perTile = false;
        const left = this.rel(m.one(2, 'input'));
        const right = this.rel(m.one(3, 'input'));
        const type = m.int(6);
        if (type !== 1 && type !== 5 && type !== 8)
          no('an outer or anti join gives a row because another is missing');
        const pair = [...left.tags, ...right.tags];
        for (const e of m.many(4)) this.condition(e, pair);
        const tags = type === 1 ? pair : type === 5 ? left.tags : right.tags;
        for (const e of m.many(5)) this.condition(e, tags);
        const linear = type === 1 && left.linear && right.linear;
        return this.emit(m, { tags, source: null, linear });
      }
      case 7: {
        const m = new Message(b, 'a projection', [1, 2, 3]);
        const input = this.rel(m.one(2, 'input'));
        const made = m.many(3).map((e) => tagOf(e, input.tags, this.fns));
        const { joins } = input;
        const same = m.many(3).map((e) => joins?.all[plainColumn(e) ?? -1] ?? null);
        return this.emit(m, {
          tags: [...input.tags, ...made],
          source: null,
          linear: input.linear,
          joins: joins ? { ...joins, all: [...joins.all, ...same] } : null,
        });
      }
      case 8: {
        const m = new Message(b, 'a set operation', [1, 2, 3]);
        this.perTile = false;
        const inputs = m.many(2).map((x) => this.rel(x).tags);
        const op = m.int(3);
        if (op < 3 || op > 6) no('EXCEPT gives a row because another is missing');
        if (op !== 6) inputs.forEach((tags) => this.allFixed(tags, 'a set operation'));
        const first = inputs[0] ?? no('a set operation with no input');
        if (inputs.some((tags) => tags.length !== first.length)) no('a union of unlike rows');
        return this.emit(m, {
          tags: first.map((_, i) => inputs.map((tags) => tags[i] as Tag).reduce(both)),
          source: null,
          // What one table adds to a union does not come with the rows of the other.
          linear: false,
        });
      }
      case 12: {
        const m = new Message(b, 'a cross join', [1, 2, 3]);
        this.perTile = false;
        const sides = [m.one(2, 'input'), m.one(3, 'input')].map((x) => this.rel(x));
        return this.emit(m, {
          tags: sides.flatMap((x) => x.tags),
          source: null,
          linear: sides.every((x) => x.linear),
        });
      }
      default:
        return no('an operator that is not judged');
    }
  }

  private read(b: Uint8Array): Judged {
    const m = new Message(b, 'a read', [1, 2, 3, 4, 7, 11]);
    const table = new Message(m.one(7, 'table'), 'a table', [1]).many(1).map(text).join('.');
    const schema = new Message(m.one(2, 'schema'), 'a schema', [1, 2]).many(1).map(text);
    const bounds: Bounds = {};
    const filters = [...m.many(3), ...m.many(11)];
    for (const f of filters) {
      this.condition(
        f,
        schema.map(() => 'fixed'),
      );
      boundsOf(f, schema, this.fns, bounds);
    }
    const mask = m.maybe(4);
    let names = schema;
    if (mask) {
      const select = new Message(mask, 'a column list', [1, 2]).maybe(1);
      const items = select ? new Message(select, 'a column list', [1]).many(1) : [];
      names = items.map(
        (i) => schema[new Message(i, 'a part of a column', [1]).int(1)] ?? no('no such column'),
      );
    }
    // A filter inside the read may use a column the answer leaves out.
    this.reads.push({ table, columns: filters.length > 0 ? schema : names, bounds });
    // One name is one set of rows, so two readings of it cannot be given different ones.
    const linear = this.reads.filter((r) => r.table === table).length === 1;
    return this.emit(m, { tags: names.map(() => 'fixed'), source: { names, bounds }, linear });
  }

  private aggregate(b: Uint8Array): Judged {
    const m = new Message(b, 'an aggregate', [1, 2, 3, 4, 5]);
    this.perTile = false;
    const input = this.rel(m.one(2, 'input'));
    if (m.many(3).length > 1) no('more than one grouping');
    const keys = m.many(5).map((e) => tagOf(e, input.tags, this.fns));
    this.allFixed(keys, 'a group');
    const joins: (Join | number | null)[] = m
      .many(5)
      .map((e, i) => (plainColumn(e) === null ? null : i));
    const measures = m.many(4).map((x): Tag => {
      const measure = new Message(x, 'an aggregate', [1, 2]);
      for (const f of measure.many(2)) this.allFixed([tagOf(f, input.tags, this.fns)], 'a filter');
      const call = new Message(measure.one(1, 'aggregate'), 'an aggregate', [1, 4, 5, 6, 7, 8]);
      const name = this.fns.get(call.int(1)) ?? no('an aggregate that is not named');
      const arg = call
        .many(7)
        .map((a) => new Message(a, 'an argument', [3]).one(3, 'argument'))
        .map((e) => tagOf(e, input.tags, this.fns))
        .reduce(both, 'fixed' as Tag);
      const way = name === 'min' ? 'down' : name === 'count' || name === 'max' ? 'up' : null;
      if (way === null) return no(`${name}() can go up or down with the next record`);
      if (arg !== 'fixed' && (name === 'count' || arg !== way))
        return no(`${name}() over a count that can still change`);
      // Two tiles may each count a value that is to be counted once.
      const distinct = call.int(6) === 2;
      const plain = call
        .many(7)
        .every((a) => plainColumn(new Message(a, 'an argument', [3]).one(3, 'argument')) !== null);
      joins.push(name === 'count' ? (distinct ? null : 'sum') : plain ? (name as Join) : null);
      return way;
    });
    return this.emit(m, {
      tags: [...keys, ...measures],
      source: null,
      linear: false,
      joins: input.linear ? { all: joins, keys: keys.length } : null,
    });
  }
}

/** The functions a plan names, by the numbers it calls them by. */
export const functionsOf = (plan: Message): Functions =>
  new Map(
    plan.many(2).map((x) => {
      const f = new Message(
        new Message(x, 'a declaration', [3]).one(3, 'function'),
        'a function',
        [1, 2, 3, 4],
      );
      return [f.int(2), text(f.maybe(3) ?? new Uint8Array(0)).replace(/:.*$/, '')] as const;
    }),
  );

/** Judges a Substrait plan's bytes. */
export function judge(plan: Uint8Array): Verdict {
  let walk = new Judge(new Map());
  try {
    const p = new Message(plan, 'the plan', [1, 2, 3, 6, 8]);
    const fns = functionsOf(p);
    walk = new Judge(fns);
    const relations = p.many(3);
    if (relations.length !== 1) no('a plan has one answer');
    const top = new Message(relations[0] as Uint8Array, 'the plan', [1, 2]);
    const root = top.maybe(2);
    const answer = root && new Message(root, 'the plan', [1, 2]);
    const { tags, joins, linear } = walk.rel(
      answer ? answer.one(1, 'answer') : top.one(1, 'answer'),
    );
    const names = answer?.many(2).map(text) ?? [];
    const columns = tags.map((way, i) => ({
      name: names[i] ?? String(i),
      way: way === 'mixed' ? no('a value that can go either way') : way,
    }));
    // Without one of the keys, rows of two groups would look like one.
    const all = joins?.all ?? [];
    const whole =
      joins &&
      all.every((j) => j !== null) &&
      new Set(all.filter((j) => typeof j === 'number')).size === joins.keys &&
      new Set(columns.map((c) => c.name)).size === columns.length;
    return {
      standing: 'free',
      columns,
      reads: walk.reads,
      perTile: walk.perTile,
      linear,
      totals: whole ? all.map((j) => (typeof j === 'number' ? 'key' : (j as Join))) : null,
    };
  } catch (e) {
    if (!(e instanceof NotFree)) throw e;
    return { standing: 'close', why: e.message, tables: [...new Set(tablesOf(plan))] };
  }
}

/**
 * The tables a plan names, found wherever a message could be one: asked only for a plan that is not
 * free, to say what would have to be closed. It may name too much, never too little.
 */
function tablesOf(b: Uint8Array): string[] {
  let found: Field[];
  try {
    found = fields(b);
  } catch {
    return [];
  }
  const own = found.some((f) => f.no === 2 && f.bytes)
    ? found.flatMap((f) => (f.no === 7 && f.bytes ? tableName(f.bytes) : []))
    : [];
  return [...own, ...found.flatMap((f) => (f.bytes ? tablesOf(f.bytes) : []))];
}

function tableName(b: Uint8Array): string[] {
  try {
    const parts = fields(b);
    return parts.length > 0 && parts.every((f) => f.no === 1 && f.bytes)
      ? [parts.map((f) => text(f.bytes as Uint8Array)).join('.')]
      : [];
  } catch {
    return [];
  }
}
