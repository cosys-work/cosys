/**
 * A free plan made to say which records each of its rows comes from. Each table read gives one more column, the id of
 * the record, and every operator above passes those columns on. So the new plan is an ordinary one that any engine
 * runs, and each of its rows is one way to derive a row of the answer: the records that were joined to make it. All the
 * ways to one row, added up, are its provenance polynomial (Green, Karvounarakis and Tannen, 2007).
 *
 * It takes what `judge` calls free, but for what a mark cannot be passed through: a condition on a total, or a total of
 * totals. It fails closed: a part that is not listed here is refused.
 *
 * @module
 */

import type { SqlRow } from './sql.ts';
import { fieldOf, fields, functionsOf, Message, no, NotFree, plainColumn, text } from './plan.ts';

/** What a row adds to a total that stands in this column: one for a `count`, if it holds anything, or the value itself. */
export type Total = 'count' | 'max' | 'min';

/** A plan whose rows are the ways to derive each row of the answer. */
export interface Marked {
  readonly plan: Uint8Array;
  /** The columns of the answer, in order. In a column with a `total` stands what this way adds to it. */
  readonly columns: readonly { readonly name: string; readonly total: Total | null }[];
  /** The columns with the id of a record, one for each time a table is read. Null where the way reads none there. */
  readonly marks: readonly string[];
  /** The columns with what a total was grouped by and the answer leaves out. Rows that differ there are two. */
  readonly groups: readonly string[];
}

// Writing protocol buffers.

const bytes = (...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const varint = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  for (; v > 127; v = Math.floor(v / 128)) out.push((v % 128) | 128);
  out.push(v);
  return out;
};
const int = (no_: number, v: number): Uint8Array => bytes(varint(no_ * 8), varint(v));
const part = (no_: number, ...inside: readonly Uint8Array[]): Uint8Array => {
  const all = bytes(...inside);
  return bytes(varint(no_ * 8 + 2), varint(all.length), all);
};
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The fields of a message as they came, but for those with these numbers. */
// It writes back no number of a fixed width, and an operator has none outside its expressions.
function others(m: Uint8Array, not: readonly number[]): Uint8Array {
  const kept: Uint8Array[] = [];
  for (const f of fields(m)) {
    if (not.includes(f.no)) continue;
    if (!f.bytes) kept.push(int(f.no, Number(f.int)));
    else kept.push(part(f.no, f.bytes));
  }
  return bytes(...kept);
}

const column = (at: number): Uint8Array =>
  part(2, part(1, part(2, at === 0 ? bytes() : int(1, at))), part(4));
/** A text that may be null, as a type and as the null itself. */
const TEXT = part(12, int(2, 1));
const NO_TEXT = part(1, part(29, TEXT));
/** What a `count(*)` counts: a value that is there. */
const THERE = part(1, int(1, 1));

/** A number as the eight bytes of a double. A whole one would be refused beside a column of fractions. */
const double = (v: number): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, v, true);
  return out;
};
const literal = (v: string | number | boolean): Uint8Array =>
  part(
    1,
    typeof v === 'string'
      ? part(12, utf8(v))
      : typeof v === 'boolean'
        ? int(1, v ? 1 : 0)
        : bytes([11 * 8 + 1], double(v)),
  );

// Expressions. Only the numbers of the columns change.

type Places = readonly number[];

/** An expression that reads its columns where they are now. */
function moved(expr: Uint8Array, to: Places): Uint8Array {
  const [kind] = fields(expr);
  if (!kind?.bytes) return no('an expression that is not judged');
  const inner = kind.bytes;
  const at = (e: Uint8Array): Uint8Array => moved(e, to);
  /** The same message, with the expressions in these fields moved. */
  const within = (m: Uint8Array, which: readonly number[]): Uint8Array =>
    bytes(
      ...fields(m).map((f) =>
        !f.bytes
          ? int(f.no, Number(f.int))
          : part(f.no, which.includes(f.no) ? at(f.bytes) : f.bytes),
      ),
    );
  const clauses = (which: readonly number[], rest: readonly number[]): Uint8Array =>
    bytes(
      ...fields(inner).map((f) => {
        if (!f.bytes) return int(f.no, Number(f.int));
        if (f.no === 1) return part(1, within(f.bytes, which));
        return part(f.no, rest.includes(f.no) ? at(f.bytes) : f.bytes);
      }),
    );
  switch (kind.no) {
    case 1:
      return expr;
    case 2: {
      const was = fieldOf(inner);
      const now = to[was] ?? no('a column that is not there');
      return now < 0 ? no('a total is used to work out something else') : column(now);
    }
    case 3:
      return part(
        3,
        ...fields(inner).map((f) =>
          !f.bytes
            ? int(f.no, Number(f.int))
            : part(f.no, f.no === 4 ? within(f.bytes, [3]) : f.bytes),
        ),
      );
    case 6:
      return part(6, clauses([1, 2], [2]));
    case 7:
      return part(7, clauses([2], [2, 3]));
    case 8:
      return part(8, within(inner, [1, 2]));
    case 11:
      return part(11, within(inner, [2]));
    default:
      return no('an expression that is not judged');
  }
}

// Relations.

/** One of an answer's columns: where the new plan has it, and whether it is a total. */
interface Col {
  readonly at: number;
  readonly total: Total | null;
}
interface Rel {
  readonly rel: Uint8Array;
  /** How many columns it gives. */
  readonly width: number;
  readonly cols: readonly Col[];
  /** Where each mark stands, by its name. */
  readonly marks: ReadonlyMap<string, number>;
  /** Whether equal rows were made one below, so that there are more ways than rows to count. */
  readonly merged?: boolean;
  /** Where the keys of a total stand. */
  readonly keys?: readonly number[];
}
const places = (cols: readonly Col[]): Places => cols.map((c) => (c.total ? -1 : c.at));
const further = (marks: ReadonlyMap<string, number>, by: number): [string, number][] =>
  [...marks].map(([name, at]) => [name, at + by]);

class Marker {
  private reads = 0;
  constructor(
    private readonly fns: ReadonlyMap<number, string>,
    /** The tables whose rows are records. */
    private readonly of: (table: string) => boolean,
    private readonly mark: string,
  ) {}

  /** Keeps the columns that the operator gave out, in the old order. The rest stay and are not named. */
  private out(m: Message, made: Rel): Rel {
    const common = m.maybe(1);
    const emit = common && new Message(common, 'an output', [1, 2, 3]).maybe(2);
    if (!emit) return made;
    const cols = new Message(emit, 'an output', [1])
      .ints(1)
      .map((i) => made.cols[i] ?? no('a column that is not there'));
    return { ...made, cols };
  }

  rel(b: Uint8Array): Rel {
    const [kind] = fields(b);
    if (!kind?.bytes) return no('an operator that is not judged');
    const inner = kind.bytes;
    switch (kind.no) {
      case 1:
        return this.read(inner);
      case 2: {
        const m = new Message(inner, 'a filter', [1, 2, 3]);
        const input = this.rel(m.one(2, 'input'));
        const condition = moved(m.one(3, 'condition'), places(input.cols));
        return this.out(m, { ...input, rel: part(2, part(2, input.rel), part(3, condition)) });
      }
      case 4:
        return this.aggregate(inner);
      case 5: {
        // The ways come in no order.
        const m = new Message(inner, 'a sort', [1, 2, 3]);
        return this.out(m, this.rel(m.one(2, 'input')));
      }
      case 6: {
        const m = new Message(inner, 'a join', [1, 2, 3, 4, 5, 6]);
        const type = m.int(6);
        const both = this.pair(m.one(2, 'input'), m.one(3, 'input'));
        const { cols: all, left } = both;
        // A semi join keeps the rows of one side that have a match. Each match is a way of its own.
        const cols = type === 5 ? all.slice(0, left) : type === 8 ? all.slice(left) : all;
        const on = m.many(4).map((e) => part(4, moved(e, places(all))));
        const after = m.many(5).map((e) => part(5, moved(e, places(cols))));
        const rel = part(6, both.inputs, ...on, ...after, int(6, 1));
        return this.out(m, { ...both, rel, cols, merged: type !== 1 || both.merged });
      }
      case 7: {
        const m = new Message(inner, 'a projection', [1, 2, 3]);
        const input = this.rel(m.one(2, 'input'));
        const at = places(input.cols);
        const made: Uint8Array[] = [];
        const cols = m.many(3).map((e): Col => {
          const plain = plainColumn(e);
          // One that is only given another place stays where it is, and can be a total.
          if (plain !== null) return input.cols[plain] ?? no('a column that is not there');
          made.push(part(3, moved(e, at)));
          return { at: input.width + made.length - 1, total: null };
        });
        return this.out(m, {
          rel: made.length > 0 ? part(7, part(2, input.rel), ...made) : input.rel,
          width: input.width + made.length,
          cols: [...input.cols, ...cols],
          marks: input.marks,
          merged: input.merged ?? false,
          keys: input.keys ?? [],
        });
      }
      case 8:
        return this.union(inner);
      case 12: {
        const m = new Message(inner, 'a cross join', [1, 2, 3]);
        const both = this.pair(m.one(2, 'input'), m.one(3, 'input'));
        return this.out(m, { ...both, rel: part(12, both.inputs) });
      }
      default:
        return no('an operator that is not judged');
    }
  }

  private pair(a: Uint8Array, b: Uint8Array) {
    const [left, right] = [this.rel(a), this.rel(b)];
    // A join would count a row of a total once for each match.
    if ([...left.cols, ...right.cols].some((c) => c.total))
      no('a total is joined to something else');
    return {
      inputs: bytes(part(2, left.rel), part(3, right.rel)),
      left: left.cols.length,
      width: left.width + right.width,
      cols: [...left.cols, ...right.cols.map((c) => ({ ...c, at: c.at + left.width }))],
      marks: new Map([...left.marks, ...further(right.marks, left.width)]),
      merged: [left, right].some((x) => x.merged),
    };
  }

  private union(b: Uint8Array): Rel {
    const m = new Message(b, 'a set operation', [1, 2, 3]);
    const op = m.int(3);
    if (op !== 5 && op !== 6) no('an intersection written as a set operation');
    const all = m.many(2).map((x) => this.rel(x));
    if (all.some((x) => x.cols.some((c) => c.total))) no('totals are put into a union');
    const names = all.flatMap((x) => [...x.marks.keys()]);
    const inputs = all.map((x) => {
      // Each gives the answer's columns and then every mark, null for one that is not its own.
      const made = [
        ...x.cols.map((c) => column(c.at)),
        ...names.map((n) => (x.marks.has(n) ? column(x.marks.get(n) as number) : NO_TEXT)),
      ];
      const emit = part(1, part(2, part(1, bytes(...made.map((_, i) => varint(x.width + i))))));
      return part(2, part(7, emit, part(2, x.rel), ...made.map((e) => part(3, e))));
    });
    const n = all[0]?.cols.length ?? 0;
    return this.out(m, {
      rel: part(8, ...inputs, int(3, 6)),
      width: n + names.length,
      cols: Array.from({ length: n }, (_, at) => ({ at, total: null })),
      marks: new Map(names.map((name, i) => [name, n + i])),
      merged: op === 5 || all.some((x) => x.merged),
    });
  }

  /** The rows a group is made of, each with what it adds to the totals. */
  private aggregate(b: Uint8Array): Rel {
    const m = new Message(b, 'an aggregate', [1, 2, 3, 4, 5]);
    const input = this.rel(m.one(2, 'input'));
    const at = places(input.cols);
    const made: Uint8Array[] = [];
    const add = (e: Uint8Array, total: Total | null): Col => {
      made.push(part(3, e));
      return { at: input.width + made.length - 1, total };
    };
    const keys = m.many(5).map((e) => add(moved(e, at), null));
    const totals = m.many(4).map((x) => {
      const measure = new Message(x, 'an aggregate', [1, 2]);
      if (measure.many(2).length > 0)
        no('a total counts only the rows that pass a filter of its own');
      const call = new Message(measure.one(1, 'aggregate'), 'an aggregate', [1, 4, 5, 6, 7, 8]);
      if (call.int(6) === 2) no('a count of different values');
      const name = this.fns.get(call.int(1));
      if (name !== 'count' && name !== 'max' && name !== 'min')
        return no('a total that is not judged');
      // The greatest of some values is the same however often one is there. A count is not.
      if (name === 'count' && input.merged) no('a count of rows that stand for several');
      const args = call.many(7).map((a) => new Message(a, 'an argument', [3]).one(3, 'argument'));
      if (args.length > 1) no('a total of several columns');
      return add(args[0] ? moved(args[0], at) : THERE, name);
    });
    return this.out(m, {
      rel: made.length > 0 ? part(7, part(2, input.rel), ...made) : input.rel,
      width: input.width + made.length,
      cols: [...keys, ...totals],
      marks: input.marks,
      merged: true,
      keys: totals.length > 0 ? keys.map((c) => c.at) : [],
    });
  }

  private read(b: Uint8Array): Rel {
    const m = new Message(b, 'a read', [1, 2, 3, 4, 7, 11]);
    const table = new Message(m.one(7, 'table'), 'a table', [1]).many(1).map(text).join('.');
    const schema = new Message(m.one(2, 'schema'), 'a schema', [1, 2]);
    const all = schema.many(1).length;
    const mask = m.maybe(4);
    const select = mask && new Message(mask, 'a column list', [1, 2]).maybe(1);
    const items = select ? new Message(select, 'a column list', [1]).many(1) : [];
    const given = mask
      ? items.map((i) => new Message(i, 'a part of a column', [1]).int(1))
      : Array.from({ length: all }, (_, i) => i);
    const cols = given.map((_, at) => ({ at, total: null }));
    if (!this.of(table)) {
      const rel = part(1, others(b, [1]));
      return this.out(m, { rel, width: given.length, cols, marks: new Map() });
    }
    const name = `${this.mark}${this.reads++}`;
    const struct = schema.one(2, 'types');
    const wider = part(
      2,
      ...schema.many(1).map((n) => part(1, n)),
      part(1, utf8(this.mark)),
      part(2, struct, part(1, TEXT)),
    );
    const picked = [...given, all].map((i) => part(1, i === 0 ? bytes() : int(1, i)));
    const rel = part(1, wider, others(b, [1, 2, 4]), part(4, part(1, ...picked), int(2, 1)));
    return this.out(m, {
      rel,
      width: given.length + 1,
      cols,
      marks: new Map([[name, given.length]]),
    });
  }
}

/**
 * The plan that gives the ways. `records` says which tables are of records, and each of those must be given to the engine
 * with one more column after its own, named `mark`, that holds the record's id. No more than `most` ways are given. The
 * text says why a plan cannot be marked. `where` gives only the ways to rows that hold these values, in columns that are no total.
 */
export function marked(
  plan: Uint8Array,
  records: (table: string) => boolean,
  {
    mark = '@record',
    most,
    where = {},
  }: { readonly mark?: string; readonly most?: number; readonly where?: SqlRow } = {},
): Marked | string {
  try {
    const p = new Message(plan, 'the plan', [1, 2, 3, 6, 8]);
    const top = new Message(p.one(3, 'answer'), 'the plan', [1, 2]);
    const root = top.maybe(2);
    const answer = root && new Message(root, 'the plan', [1, 2]);
    const fns = new Map(functionsOf(p));
    const made = new Marker(fns, records, mark).rel(
      answer ? answer.one(1, 'answer') : top.one(1, 'answer'),
    );
    const names = answer?.many(2).map(text) ?? [];
    const columns = made.cols.map((c, i) => ({ name: names[i] ?? String(i), total: c.total }));
    const marks = [...made.marks.keys()];
    const shown = new Set(made.cols.map((c) => c.at));
    const hidden = made.cols.some((c) => c.total)
      ? (made.keys ?? []).filter((at) => !shown.has(at))
      : [];
    const groups = hidden.map((_, i) => `${mark}.group${i}`);
    const outs = [...made.cols.map((c) => c.at), ...made.marks.values(), ...hidden];
    const emit = part(1, part(2, part(1, bytes(...outs.map((_, i) => varint(made.width + i))))));
    const declared: Uint8Array[] = [];
    const call = (name: string, ...args: readonly Uint8Array[]): Uint8Array => {
      let at = [...fns].find(([, n]) => n === name)?.[0];
      if (at === undefined) {
        at = Math.max(0, ...fns.keys()) + 1;
        fns.set(at, name);
        declared.push(part(2, part(3, int(2, at), part(3, utf8(name)))));
      }
      return part(3, int(1, at), ...args.map((a) => part(4, part(3, a))));
    };
    let rel = made.rel;
    for (const [name, value] of Object.entries(where)) {
      const found = columns.findIndex((c) => c.name === name);
      const col = made.cols[found];
      if (!col) return `the answer has no column ${name}`;
      if (col.total) return `${name} is a total, and a row is asked for by its other columns`;
      const is =
        value === null
          ? call('is_null', column(col.at))
          : call('equal', column(col.at), literal(value));
      rel = part(2, part(2, rel), part(3, is));
    }
    rel = part(7, emit, part(2, rel), ...outs.map((at) => part(3, column(at))));
    if (most !== undefined) rel = part(3, part(2, rel), int(4, most));
    return {
      plan: bytes(
        others(plan, [3]),
        ...declared,
        part(
          3,
          part(
            2,
            part(1, rel),
            ...[...columns.map((c) => c.name), ...marks, ...groups].map((n) => part(2, utf8(n))),
          ),
        ),
      ),
      columns,
      marks,
      groups,
    };
  } catch (e) {
    if (e instanceof NotFree) return e.message;
    throw e;
  }
}
