/**
 * One definition for each kind of record: the reader that the door uses, the types of what is written and read, and the
 * columns to pack. What a kind takes stays as it is under its name, so a build can hold it to what was saved of it.
 *
 * @module
 */

import {
  PenError,
  parseArchetype,
  type Archetype,
  type ArchetypeName,
  type Parsed,
  type Rec,
} from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';

import { misfit } from './archetypes.ts';
import { MEMBERSHIP } from './members.ts';
import { STOLEN_KEY } from './stolen.ts';
import type { Content, Draft } from './sealed.ts';
import { SEAL, STAMP } from './seals.ts';
import type { Shape, Shapes } from './tile.ts';
import { parseWords } from './words.ts';

/** What Zod, Valibot, ArkType and others give alike (standardschema.dev), as far as it is used here. */
export interface Schema<In = unknown, Out = In> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => Read<Out> | Promise<Read<Out>>;
    readonly types?: { readonly input: In; readonly output: Out } | undefined;
    /** A schema that can describe itself is compared by its description as well as by its samples. */
    readonly jsonSchema?: {
      readonly input: (options: { readonly target: 'draft-2020-12' }) => Record<string, unknown>;
    };
  };
}
type Read<Out> =
  | { readonly value: Out; readonly issues?: undefined }
  | {
      readonly issues: readonly {
        readonly message: string;
        readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
      }[];
    };

/** What a draft of this kind holds. */
export interface DraftOf<In> {
  readonly entity: string;
  readonly body: In;
  /** Now, in milliseconds, when left out. */
  readonly stamp?: number;
  readonly refs?: Rec['refs'];
}

/** A record that was opened, with the body that its kind reads. */
export type RecOf<Out> = Omit<Rec, 'body'> & { readonly body: Out };

/**
 * A kind of record, as `kind` defines it. Give it to `kindsOf` to open a log that takes it, and to `records`
 * to read and write its records with their types.
 */
export interface Kind<
  In = never,
  Out = unknown,
  A extends Archetype | undefined = Archetype | undefined,
> {
  /** Its name and version, as in `reading@1`. */
  readonly concept: string;
  /** A record of it to append. The door reads the body before it is sealed. */
  readonly draft: (d: DraftOf<In>) => Draft;
  /** Reads a body, or throws a `PenError` that says what is wrong with it. */
  readonly read: (body: unknown) => Out;
  readonly shape?: Shape;
  /** Whether a record of it can be ended by another that has no body. */
  readonly delete?: boolean;
  /** Whether a record of it is written open. */
  readonly plain?: boolean;
  /** Whether a model reads its text, or wrote it. */
  readonly agentic?: boolean;
  /** The kind that a whole body is read with, when a record of this one may hold only what changed (`withDiffs`). */
  readonly diffs?: Kind<In, Out, A>;
  /** How its records of one entity merge. */
  readonly archetype?: A;
  /** What a build keeps of it. */
  readonly described: Described;
}

/** What is saved of a kind: how its schema describes itself, and what it made of its samples. */
export interface Described {
  /** A JSON Schema of what it takes. */
  readonly schema: unknown;
  readonly samples: readonly Sample[];
  /** There when a record of it can be ended. */
  readonly delete?: true;
  /** There when a record of it is written open. */
  readonly plain?: true;
  /** There when a model reads its text, or wrote it. */
  readonly agentic?: true;
  /** How its records of one entity merge, when it says so. */
  readonly archetype?: Archetype;
}
/**
 * What a kind made of one of its samples. A build that saved it can tell when the kind begins to read the
 * same body differently.
 */
export interface Sample {
  readonly given: unknown;
  /** What was read of it, or that it is refused. */
  readonly reads: unknown;
  readonly refused?: true;
}

const VERSIONED = /^[^\s@]+@[1-9]\d*$/;

/**
 * Defines a kind. Give samples of what it takes and of what it refuses. A rule that a schema cannot describe, such as
 * Zod's `refine`, is held to them alone.
 *
 * A body with a field that the schema would leave out is refused, so that nothing is lost without a word.
 */
export function kind<In, Out, const A extends Archetype | ArchetypeName | undefined = undefined>(
  concept: string,
  o: {
    readonly body: Schema<In, Out>;
    /** Fields that get a packed column. */
    readonly shape?: Shape;
    readonly samples: readonly [unknown, ...unknown[]];
    /** Leaves out the fields that the schema does not know, where a body that has one is refused otherwise. */
    readonly dropsUnknown?: boolean;
    /**
     * Lets in a record whose body is `null`, which is how `delete` of `@cosys/prismql` ends another. It is refused
     * otherwise, as the schema refuses it. The log itself refuses one that names no request to delete.
     */
    readonly delete?: boolean;
    /**
     * Writes its records open in a sealed log: signed, and not encrypted. A first read is about three times as fast over
     * thousands of records, since nothing has to be opened. **Such a record can never be redacted**, and whoever has its tile can read it, a mailbox too. So a kind that can be
     * about a person is best left without it. Say nothing, and its records are encrypted.
     */
    readonly plain?: boolean;
    /**
     * For a kind whose text a model will read, or a model wrote. Once the schema has read a body, and before it is encrypted,
     * characters that nobody can see are taken out of its text, and the marks that models read as their own are broken with a
     * space. Words that read as orders are kept, as `parseWords` tells.
     */
    readonly agentic?: boolean;
    /**
     * How its records of one entity merge: `versioned('categorical')`, `'monoidal'`, or a `product` of parts. `value` of `records` then gives what
     * they come to, and a body that cannot be merged so is refused. Only a kind with versions, or one that leaves this out, has `replace`.
     */
    readonly archetype?: A;
    /** A JSON Schema of the body, for a schema that cannot give its own. */
    readonly describes?: Readonly<Record<string, unknown>>;
  },
): Kind<In, Out, ArchetypeOf<A>> {
  if (!VERSIONED.test(concept))
    throw new PenError(`${concept} has no version, as reading@1 has, so it could never change`);
  const { validate, vendor, jsonSchema } = o.body['~standard'];
  const archetype = o.archetype === undefined ? undefined : parsed(concept, o.archetype);
  const checked = (value: Out): Out => {
    const why = archetype && misfit(archetype, value);
    if (why) throw new PenError(why);
    return value;
  };
  const read = (body: unknown): Out => {
    const found = validate(body);
    if (found instanceof Promise) {
      // It may still fail, as Zod's does when a `transform` throws, and a rejection that nobody takes ends a Node program.
      found.catch(() => undefined);
      throw new PenError(
        `the schema of ${concept} gave no answer at once: it waits for something, or it threw`,
      );
    }
    if (found.issues) throw new PenError(found.issues.map(told).join('; '));
    const lost = o.dropsUnknown ? [] : dropped(body, found.value);
    if (lost.length > 0)
      throw new PenError(
        `${lost.join(' and ')} would be left out, since ${concept} does not keep ${lost.length > 1 ? 'them' : 'it'}`,
      );
    if (!o.agentic) return checked(found.value);
    // Checked once more, since text of nothing but unseen characters is now empty, and would be kept and never read again.
    const clean = validate(cleaned(found.value));
    if (clean instanceof Promise) throw new PenError(`the schema of ${concept} answers late`);
    if (clean.issues)
      throw new PenError(`without what nobody can see in it, ${clean.issues.map(told).join('; ')}`);
    return checked(clean.value);
  };
  const described = (): Described => {
    const { $schema: _, ...schema } = o.describes ?? ownWords(concept, vendor, jsonSchema);
    const samples = o.samples.map((given) => sampled(read, given));
    return {
      schema,
      samples,
      ...(o.delete && { delete: true as const }),
      ...(o.plain && { plain: true as const }),
      ...(o.agentic && { agentic: true as const }),
      ...(archetype && { archetype }),
    };
  };
  return {
    concept,
    read,
    draft: ({ entity, body, stamp = Date.now(), refs = [] }) => ({
      concept,
      entity,
      body,
      stamp,
      refs,
    }),
    ...(o.shape && { shape: o.shape }),
    ...(o.delete && { delete: true }),
    ...(o.plain && { plain: true }),
    ...(o.agentic && { agentic: true }),
    ...(archetype && { archetype: archetype as never }),
    get described() {
      return described();
    },
  };
}

/** The archetype of a kind by what it was given: a plain name stands for its case. */
type ArchetypeOf<A> = A extends undefined ? undefined : Extract<Parsed<A>, Archetype>;

function parsed(concept: string, given: Archetype | ArchetypeName): Archetype {
  try {
    return parseArchetype(given);
  } catch (e) {
    throw new PenError(`${concept}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

type Fields = Readonly<Record<string, unknown>>;

/** The same value, with each text in it as a model may read it. A name of a field is its kind's own, and stays. */
function cleaned<T>(x: T): T {
  if (typeof x === 'string') return parseWords(x).text as T;
  if (Array.isArray(x)) return x.map(cleaned) as T;
  // Something with a text of its own, such as a date, has no words in it.
  if (
    typeof x !== 'object' ||
    x === null ||
    typeof (x as { toJSON?: unknown }).toJSON === 'function'
  )
    return x;
  return Object.fromEntries(Object.entries(x).map(([name, value]) => [name, cleaned(value)])) as T;
}

/** The paths of what was given and is not in what was read of it. */
function dropped(given: unknown, read: unknown, path = ''): string[] {
  const at = (name: string): string => (path === '' ? name : `${path}.${name}`);
  if (typeof given !== 'object' || given === null || typeof read !== 'object' || read === null)
    return [];
  // A value with a text of its own, such as a date, was read as a whole.
  if (typeof (read as { readonly toJSON?: unknown }).toJSON === 'function') return [];
  return Object.entries(given).flatMap(([name, value]) => {
    if (value === undefined) return [];
    const kept = Object.hasOwn(read, name) ? (read as Fields)[name] : undefined;
    return kept === undefined ? [at(name)] : dropped(value, kept, at(name));
  });
}

const WAYS: Readonly<Record<string, string>> = {
  valibot: 'wrap it in `toStandardJsonSchema` of @valibot/to-json-schema',
  effect: 'wrap it in `Schema.toStandardJSONSchemaV1` as well',
};

/** How a schema describes itself. Without that a change to it could go unseen, so then nothing is saved. */
function ownWords(
  concept: string,
  vendor: string,
  jsonSchema: Schema['~standard']['jsonSchema'],
): Fields {
  if (!jsonSchema)
    throw new PenError(
      `the schema of ${concept} does not describe itself, so a change to it could go unseen: ${WAYS[vendor] ?? 'give one that does'}, or give the kind a JSON Schema as \`describes\``,
    );
  try {
    return jsonSchema.input({ target: 'draft-2020-12' });
  } catch (e) {
    throw new PenError(
      `the schema of ${concept} cannot describe itself: ${e instanceof Error ? e.message : String(e)}. Give the kind a JSON Schema as \`describes\``,
    );
  }
}

function told(issue: {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}): string {
  const path = (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p));
  return path.length > 0 ? `${path.join('.')}: ${issue.message}` : issue.message;
}

function sampled(read: (body: unknown) => unknown, given: unknown): Sample {
  try {
    // As a file would give it back.
    return { given, reads: JSON.parse(JSON.stringify(read(given) ?? null)) as unknown };
  } catch (e) {
    if (e instanceof PenError) return { given, reads: null, refused: true };
    throw e;
  }
}

/** PenLog's own records that a log keeps like any other. They say all they have to say in their refs. */
const IN_REFS: ReadonlySet<string> = new Set([MEMBERSHIP, SEAL, STAMP, STOLEN_KEY]);
const isEmpty = (body: unknown): boolean =>
  body === null ||
  (typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0);

/**
 * For `PenLog.open`, sealed or not: the reader of these kinds and no others, the columns of each, and which are written open. Changes of
 * membership, seals and stamps are known without a kind, with an empty body.
 */
export function kindsOf(kinds: readonly Kind[]): {
  readonly content: (concept: string, given: Content) => Content | null;
  readonly shapes: Shapes;
  readonly plain: ReadonlySet<string>;
  readonly diffs?: ReadonlyMap<string, (body: unknown) => unknown>;
} {
  const diffs = new Map(kinds.flatMap((k) => (k.diffs ? [[k.concept, k.diffs.read]] : [])));
  const byName = named(kinds);
  return {
    content: (concept, { entity, body }) => {
      const known = byName.get(concept);
      if (known) return { entity, body: body === null && known.delete ? null : known.read(body) };
      if (!IN_REFS.has(concept)) return null;
      if (!isEmpty(body)) throw new PenError('it says all in its refs, so its body is empty');
      return { entity, body };
    },
    shapes: Object.fromEntries(kinds.flatMap((k) => (k.shape ? [[k.concept, k.shape]] : []))),
    plain: new Set(kinds.flatMap((k) => (k.plain ? [k.concept] : []))),
    ...(diffs.size > 0 && { diffs }),
  };
}

/** What is used of a codec of `@cosys/macer`. */
export interface ConceptCodec {
  fromJson(json: unknown): unknown;
  toJson(value: never): unknown;
  valid(value: never): boolean;
}

/**
 * For `PenLog.open`, sealed or not: a door that reads each concept with its codec, such as `CONCEPTS` of `@cosys/macer`, whose
 * types and checks are written from the Lean spec. A record that ends another has no body, and is let through.
 */
export const contentOfCodecs =
  (codecs: Readonly<Record<string, ConceptCodec>>) =>
  (concept: string, { entity, body }: Content): Content | null => {
    const codec = Object.hasOwn(codecs, concept) ? codecs[concept] : undefined;
    if (!codec) return null;
    if (body === null) return { entity, body };
    const read = codec.fromJson(body) as never;
    if (!codec.valid(read)) throw new PenError(`it is not a valid ${concept}`);
    return { entity, body: codec.toJson(read) };
  };

function named(kinds: readonly Kind[]): Map<string, Kind> {
  const out = new Map(kinds.map((k) => [k.concept, k]));
  if (out.size < kinds.length) throw new PenError('two kinds have the same name and version');
  return out;
}

/**
 * What to save of these kinds, in a file beside them. Add to it, and change nothing in it. A kind whose schema cannot
 * describe itself is a `PenError`.
 */
export const describedKinds = (kinds: readonly Kind[]): Record<string, Described> =>
  Object.fromEntries([...named(kinds)].map(([name, k]) => [name, k.described]));

/**
 * What differs from what was saved, in words, for a test that expects none. Records are never rewritten, so a kind that
 * is saved must go on reading as it did, and stay.
 */
export function changedKinds(
  kinds: readonly Kind[],
  saved: Readonly<Record<string, Described>>,
): string[] {
  const now = named(kinds);
  const next = (name: string): string => name.replace(/\d+$/, (n) => String(Number(n) + 1));
  const out: string[] = [];
  for (const [name, was] of Object.entries(saved)) {
    const k = now.get(name);
    if (!k) {
      out.push(`${name} is gone, and records of it can still arrive: keep it`);
      continue;
    }
    const own = describedOr(k);
    if (typeof own === 'string') {
      out.push(own);
      continue;
    }
    if ((was.delete ?? false) !== (k.delete ?? false))
      out.push(
        was.delete
          ? `${name} no longer lets a record be ended, and there may be some that were: keep its delete`
          : `${name} now lets a record be ended: save what describedKinds says of it`,
      );
    if ((was.plain ?? false) !== (k.plain ?? false))
      out.push(
        was.plain
          ? `${name} is encrypted from now on, and what was written open stays open: save what describedKinds says of it`
          : `${name} is now written open, so new records of it can never be redacted: save what describedKinds says of it`,
      );
    if (was.agentic && !k.agentic)
      out.push(`${name} no longer has its text cleaned for a model: keep its agentic`);
    if (!was.agentic && k.agentic)
      out.push(
        `${name} now has its text cleaned for a model, which reads old records otherwise: begin ${next(name)}`,
      );
    if (canonicalJson(was.archetype ?? null) !== canonicalJson(k.archetype ?? null))
      out.push(
        was.archetype
          ? `${name} no longer merges as it did, so old records would come to something else: keep its archetype, or begin ${next(name)}`
          : `${name} now says how its records merge: save what describedKinds says of it`,
      );
    // By the old samples, whatever samples it has now.
    for (const s of was.samples) {
      const reads = sampled(k.read, s.given);
      if (canonicalJson(reads) !== canonicalJson(s))
        out.push(
          `${name} reads ${canonicalJson(s.given)} as ${wording(reads)}, and it was ${wording(s)}: leave it, and begin ${next(name)}`,
        );
    }
    if (canonicalJson(own.schema) !== canonicalJson(was.schema))
      out.push(`${name} has another schema than was saved: leave it, and begin ${next(name)}`);
  }
  for (const [name, k] of now) {
    if (Object.hasOwn(saved, name)) continue;
    const own = describedOr(k);
    out.push(typeof own === 'string' ? own : `${name} is new: save what describedKinds says of it`);
  }
  return out;
}

/** What is to be saved of a kind, or why it cannot be. */
function describedOr(k: Kind): Described | string {
  try {
    return k.described;
  } catch (e) {
    if (e instanceof PenError) return e.message;
    throw e;
  }
}

const wording = (s: Sample): string => (s.refused ? 'refused' : canonicalJson(s.reads));
