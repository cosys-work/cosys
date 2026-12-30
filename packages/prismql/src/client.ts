/**
 * The typed client: Prisma's call shape over the engine, its types read off the schema with no
 * generated files. It builds the same JSON `Engine.run` takes, so a call made here and a request
 * sent over a wire are one language.
 *
 * @module
 */

import type { Engine, ManyOutcome, ReadOutcome, UpsertOutcome, WriteOutcome } from './engine.ts';
import { Latest } from './latest.ts';
import { allows } from './operations.ts';
import { OPS, type ReadOptions, type Scalar } from './request.ts';
import {
  isVersioned,
  type Field,
  type Model,
  type Relation,
  type Schema,
  type VersionedModel,
} from './schema.ts';

export type Value<F extends Field> = F extends { type: 'number' }
  ? number
  : F extends { type: 'boolean' }
    ? boolean
    : F extends { oneOf: readonly (infer U)[] }
      ? U
      : string;

export type Optional<M extends Model> = {
  [K in keyof M['fields']]: M['fields'][K] extends { optional: true } ? K : never;
}[keyof M['fields']];

export type Body<M extends Model> = {
  -readonly [K in Exclude<keyof M['fields'], Optional<M>>]: Value<M['fields'][K]>;
} & { -readonly [K in Optional<M>]?: Value<M['fields'][K]> };

/** What a request asks for, on a concept that is one. */
export type Asks<M extends Model> = M extends { asks: true }
  ? { asks: readonly string[] | 'everything' }
  : unknown;

export type Columns = { id: string; entity: string; author: string; stamp: number };
export type Marks = { replacedBy?: string[]; endedBy?: string[] };
export type Relations<M extends Model> =
  M['relations'] extends Readonly<Record<string, Relation>> ? M['relations'] : Record<never, never>;
// A conditional, never an intersection: `S[N] & Model` would add `fields`' index signature.
export type ModelAt<S extends Schema, N> = N extends keyof S ? S[N] : never;
export type Target<S extends Schema, R> = R extends { concept: infer N } ? ModelAt<S, N> : never;

/** The tests that go by order, and by text, where the value has them. */
export type OrderedTests<V> = V extends string
  ? { [K in 'lt' | 'lte' | 'gt' | 'gte' | 'contains' | 'startsWith' | 'endsWith']?: string }
  : V extends number
    ? { [K in 'lt' | 'lte' | 'gt' | 'gte']?: number }
    : unknown;
type TestOf<V> =
  | V
  | ({
      equals?: V;
      not?: V;
      in?: readonly V[];
      notIn?: readonly V[];
      isSet?: boolean;
    } & OrderedTests<V>);

/** A filter on one concept's rows, typed by its schema. */
export type WhereOf<S extends Schema, M extends Model> = {
  AND?: readonly WhereOf<S, M>[];
  OR?: readonly WhereOf<S, M>[];
  NOT?: WhereOf<S, M>;
} & { [K in keyof Columns]?: TestOf<Columns[K]> } & {
  [K in keyof M['fields']]?: TestOf<Value<M['fields'][K]>>;
} & {
  [K in keyof Relations<M>]?: {
    [Q in 'some' | 'none' | 'every']?: WhereOf<S, Target<S, Relations<M>[K]>>;
  };
};

/** The related rows a read brings along, typed by its schema. */
export type IncludeOf<S extends Schema, M extends Model> = {
  [K in keyof Relations<M>]?: true | { include?: IncludeOf<S, Target<S, Relations<M>[K]>> };
};

export type Column<M extends Model> = keyof Columns | keyof M['fields'];
export type Numbers<M extends Model> = {
  [K in keyof M['fields']]: M['fields'][K] extends { type: 'number' } ? K : never;
}[keyof M['fields']];

/** What `findMany` takes for one concept. */
export interface FindManyOf<S extends Schema, M extends Model> extends ReadOptions {
  where?: WhereOf<S, M>;
  select?: { [K in Column<M>]?: true };
  include?: IncludeOf<S, M>;
  orderBy?: readonly { [K in Column<M>]?: 'asc' | 'desc' }[];
  take?: number;
}

/** What `aggregate` takes for one concept. */
export interface AggregateOf<S extends Schema, M extends Model> extends ReadOptions {
  where?: WhereOf<S, M>;
  _count?: true;
  _sum?: { [K in Numbers<M>]?: true };
  _avg?: { [K in Numbers<M>]?: true };
  _min?: { [K in Numbers<M>]?: true };
  _max?: { [K in Numbers<M>]?: true };
}

type Included<S extends Schema, M extends Model, I> = {
  [K in keyof I & keyof Relations<M>]: Relations<M>[K] extends { kind: 'one' }
    ? RowOf<S, Target<S, Relations<M>[K]>, I[K]> | null
    : RowOf<S, Target<S, Relations<M>[K]>, I[K]>[];
};

/** The row a call gives, narrowed by its `select` and widened by its `include`. */
export type RowOf<S extends Schema, M extends Model, A> = (A extends { select: infer P }
  ? { id: string } & Pick<Columns & Body<M>, keyof P & keyof (Columns & Body<M>)>
  : Columns & Body<M> & Asks<M>) &
  Marks &
  (A extends { include: infer I } ? Included<S, M, I> : unknown);

/** A number that only rises, one that only falls, or, where the read was not monotone, neither. */
export type Bound = { atLeast: number } | { atMost: number };
/** Exact when the call named a close or asked for what is held; a bound, or exact, otherwise. */
export type Num<A> = A extends { under: string } | { asHeld: true } ? number : number | Bound;

/** What the folds of `A` give. `O` holds options given beside it. */
export type Aggregated<A, O = unknown> = {
  [K in keyof A & ('_count' | '_sum' | '_avg' | '_min' | '_max')]: K extends '_count'
    ? Num<A & O>
    : { [F in keyof A[K]]: Num<A & O> | null };
} & { passedOver?: string[] };

export type Data<M extends Model> = Body<M> & {
  [K in keyof Relations<M> as Relations<M>[K] extends { kind: 'one' } ? K : never]?: {
    connect: { id: string };
  };
} & Asks<M>;

export type UniqueWhere<M extends Model> =
  | { id: string }
  | (M['unique'] extends readonly (infer U)[]
      ? { [K in U & keyof M['fields']]: { [P in K]: Value<M['fields'][P]> } }[U & keyof M['fields']]
      : never);

/** What `latest` takes for one concept: which of the current versions, and as of when. */
export type LatestOf<S extends Schema, M extends Model> = Omit<
  FindManyOf<S, M>,
  'versions' | 'under' | 'asHeld'
>;

/** What `upsert` takes, for a concept that has it. */
export interface UpsertOf<M extends Model> {
  where: { entity: string };
  create: Data<M>;
  update: Partial<Data<M>>;
}

/** `Then` for a concept that has `upsert`: one with versions, and no field that is unique. */
export type IfUpsert<M extends Model, Then> = M extends VersionedModel
  ? M extends { unique: readonly [unknown, ...unknown[]] }
    ? unknown
    : Then
  : unknown;

/**
 * One concept's operations. `update`, `updateMany`, `upsert` and `latest` exist only where the archetype is versioned, and `delete`
 * where the schema allows it.
 */
export type Delegate<S extends Schema, M extends Model> = {
  findMany<const A extends FindManyOf<S, M>>(args?: A): Promise<ReadOutcome<RowOf<S, M, A>[]>>;
  findUnique(args: {
    where: UniqueWhere<M>;
    asHeld?: boolean;
  }): Promise<ReadOutcome<RowOf<S, M, unknown> | null>>;
  aggregate<const A extends AggregateOf<S, M>>(args: A): Promise<ReadOutcome<Aggregated<A>>>;
  groupBy<const A extends AggregateOf<S, M> & { by: readonly Column<M>[] }>(
    args: A,
  ): Promise<ReadOutcome<({ by: Record<string, Scalar | null> } & Aggregated<A>)[]>>;
  create(args: { data: { entity: string } & Data<M> }): Promise<WriteOutcome<RowOf<S, M, unknown>>>;
} & (M extends VersionedModel
  ? {
      update(args: {
        where: { id: string; alsoReplaces?: readonly string[] };
        data: Partial<Data<M>>;
      }): Promise<WriteOutcome<RowOf<S, M, unknown>>>;
      /**
       * A new version of each current one that matches, among those that this device holds: all of them, or none when one would
       * be refused.
       */
      updateMany(args: {
        where?: WhereOf<S, M>;
        data: Partial<Data<M>>;
        asHeld: true;
      }): Promise<ManyOutcome>;
      /** The current versions, from what this device holds. Await it for one answer, or subscribe for each new one. */
      latest<const A extends LatestOf<S, M>>(args?: A): Latest<ReadOutcome<RowOf<S, M, A>[]>>;
    }
  : unknown) &
  IfUpsert<
    M,
    {
      /** A new version of the entity's current one, or its first when none is held here. */
      upsert(args: UpsertOf<M>): Promise<UpsertOutcome<RowOf<S, M, unknown>>>;
    }
  > &
  (M extends { delete: true }
    ? { delete(args: { where: { id: string } }): Promise<WriteOutcome<{ id: string }>> }
    : M extends { delete: string }
      ? {
          delete(args: {
            where: { id: string };
            request: string;
          }): Promise<WriteOutcome<{ id: string }>>;
        }
      : unknown);

/** Every concept of a schema with the operations that it allows. */
export type Client<S extends Schema> = { readonly [N in keyof S]: Delegate<S, ModelAt<S, N>> };

/** The operations of every concept, as `key`. */
export function clientOf<const S extends Schema>(engine: Engine<S>, key: string): Client<S> {
  return Object.fromEntries(
    Object.entries(engine.schema).map(([concept, m]) => {
      const ops = OPS.filter((op) => allows(m as Model, op));
      const run = (op: string, args: unknown): Promise<unknown> =>
        engine.run(key, { op, concept, args: args ?? {} });
      return [
        concept,
        {
          ...Object.fromEntries(ops.map((op) => [op, (args?: unknown) => run(op, args)])),
          ...(isVersioned(m as Model) && {
            latest: (args?: object) =>
              new Latest(
                () => run('findMany', { ...args, asHeld: true }),
                (changed) => engine.onChange(changed),
                // Which records it was read from may change while what it says does not.
                (answer) => JSON.stringify({ ...(answer as object), cut: undefined }),
              ),
          }),
        },
      ];
    }),
  ) as Client<S>;
}
