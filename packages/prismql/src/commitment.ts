/**
 * Commitments as signed records. A commitment is a `commitment@1` record that says what is settled;
 * each signer's agreement is an `attest@1` record that cosigns it. Both are appended like any
 * record, so agreeing travels the way everything else does, and it counts by the concept's seal rule.
 *
 * Two commitments on one subject conflict when no answer could follow both. A signer never attests
 * to both sides of a conflict (`Engine.attest`), and a rule needs more than half of its signers, so
 * at most one side ever counts while signers keep that promise.
 *
 * @module
 */

import { sealCounts, targets, type Rec, type SealRule } from '@cosys/meta';

import type { Scope } from './calm.ts';
import { canonicalJson } from './json.ts';
import { ATTEST, COMMITMENT, modelOf, type Schema } from './schema.ts';
import type { Scalar } from './request.ts';

/** What a commitment says, by its kind. */
export type CommitmentBody =
  /** Only the records in `cut` count for reads under `name`. */
  | {
      readonly kind: 'close';
      readonly name: string;
      readonly concepts: readonly string[];
      readonly entities: readonly string[] | null;
      readonly cut: readonly string[];
    }
  /** Of the records claiming `value`, `winner` holds it. */
  | {
      readonly kind: 'choose';
      readonly concept: string;
      readonly field: string;
      readonly value: Scalar;
      readonly winner: string;
    }
  /** The entries of one entity, in the order they apply. A longer order extends a shorter one. */
  | {
      readonly kind: 'order';
      readonly concept: string;
      readonly entity: string;
      readonly cut: readonly string[];
    };

/** What a commitment settles. Two commitments with one subject are about the same question. */
export function subjectOf(b: CommitmentBody): string {
  switch (b.kind) {
    case 'close':
      return `close:${b.name}`;
    case 'choose':
      return `choose:${canonicalJson([b.concept, b.field, b.value])}`;
    case 'order':
      return `order:${canonicalJson([b.concept, b.entity])}`;
  }
}

/** Whether following `b` also follows `a`: the same commitment, or a longer order that begins as it. */
export function follows(b: CommitmentBody, a: CommitmentBody): boolean {
  if (a.kind === 'order' && b.kind === 'order')
    return subjectOf(a) === subjectOf(b) && a.cut.every((id, i) => b.cut[i] === id);
  return canonicalJson(a) === canonicalJson(b);
}

/** Whether two commitments on one subject cannot both hold. */
export const conflicts = (a: CommitmentBody, b: CommitmentBody): boolean =>
  subjectOf(a) === subjectOf(b) && !follows(a, b) && !follows(b, a);

/** The concepts that a commitment settles. */
export const conceptsOf = (b: CommitmentBody): readonly string[] =>
  b.kind === 'close' ? b.concepts : [b.concept];

/** The rules a commitment must meet: the seal of every concept it settles. `null` if one has none. */
export function rulesOf(schema: Schema, b: CommitmentBody): readonly SealRule[] | null {
  const rules = conceptsOf(b).map((c) => modelOf(schema, c)?.seal);
  return rules.length > 0 && rules.every((r) => r !== undefined) ? rules : null;
}

/** The keys that may sign under a seal rule. */
export const signersOf = (r: SealRule): readonly string[] =>
  r.kind === 'quorum' ? r.parties : r.kind === 'witness' ? r.witnesses : [r.lessee];

const isText = (x: unknown): x is string => typeof x === 'string' && x !== '';
const isTexts = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every(isText) && new Set(x).size === x.length;

/** Why a body is no commitment under this schema, or `null`. */
export function commitmentRefusal(schema: Schema, x: unknown): string | null {
  if (typeof x !== 'object' || x === null) return 'is no object';
  const b = x as Record<string, unknown>;
  const keys = Object.keys(b).sort().join();
  const m = isText(b['concept']) ? modelOf(schema, b['concept']) : undefined;
  switch (b['kind']) {
    case 'close':
      if (keys !== 'concepts,cut,entities,kind,name') return 'has other keys than a close';
      if (!isText(b['name']) || !isTexts(b['cut'])) return 'names no cut';
      if (b['entities'] !== null && !isTexts(b['entities'])) return 'names no entities';
      return isTexts(b['concepts']) &&
        b['concepts'].length > 0 &&
        b['concepts'].every((c) => modelOf(schema, c))
        ? null
        : 'names a concept not in the schema';
    case 'choose':
      if (keys !== 'concept,field,kind,value,winner') return 'has other keys than a choice';
      return isText(b['field']) && m?.unique?.includes(b['field']) && isText(b['winner'])
        ? null
        : 'chooses on no unique field';
    case 'order':
      if (keys !== 'concept,cut,entity,kind') return 'has other keys than an order';
      return m?.bound && isText(b['entity']) && isTexts(b['cut']) ? null : 'orders no bounded sum';
    default:
      return 'is no kind of commitment';
  }
}

/** The concepts and entities that a close covers. */
export const scopeOfClose = (b: Extract<CommitmentBody, { kind: 'close' }>): Scope => ({
  concepts: b.concepts,
  entities: b.entities,
});

/** What the records about one subject say: its commitments, and who attested to each. */
export interface Ballot {
  readonly commitments: readonly Rec<CommitmentBody>[];
  readonly attests: readonly {
    readonly by: string;
    readonly at: number;
    readonly body: CommitmentBody;
  }[];
}

/** The commitments among these records, and the attestations to each. */
export function ballotOf(records: readonly Rec[]): Ballot {
  const commitments = records.filter((r) => r.concept === COMMITMENT) as Rec<CommitmentBody>[];
  const byId = new Map(commitments.map((c) => [c.id, c.body]));
  const attests = records
    .filter((r) => r.concept === ATTEST)
    .flatMap((r) =>
      targets(r, 'cosigns').flatMap((id) => {
        const body = byId.get(id);
        return body ? [{ by: r.author, at: r.stamp, body }] : [];
      }),
    );
  return { commitments, attests };
}

/**
 * The commitments that count, longest order first. An attestation counts for its own commitment and
 * for every shorter order it begins with. More than one conflicting commitment here means a signer
 * broke its promise.
 */
export function counting(schema: Schema, ballot: Ballot): readonly Rec<CommitmentBody>[] {
  const size = (b: CommitmentBody): number => (b.kind === 'choose' ? 1 : b.cut.length);
  return ballot.commitments
    .filter((c) => {
      const backing = ballot.attests.filter((a) => follows(a.body, c.body));
      return rulesOf(schema, c.body)?.every((rule) => sealCounts(rule, backing).counts) ?? false;
    })
    .sort((a, b) => size(b.body) - size(a.body) || (a.id < b.id ? -1 : 1));
}
