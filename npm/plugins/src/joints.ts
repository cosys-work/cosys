/**
 * The `joints` vocabulary (ADR-34 §6, call 16; PLAN M49-2): the view and suggestion a joint
 * symptom log may produce, and the projection it reads. The arthritis plugin, a comorbidity plugin
 * in the diabetes app, is the first to speak it.
 *
 * **The projection is shape only.** A plugin granted `joints` reads which joint and side each of
 * the patient's joint symptoms named, and when: never her rating, how long it stayed stiff, whether
 * it was swollen, or a word she wrote. Those stay in the app's own record, which draws them.
 *
 * **A view names rows; the app draws them**, as `conversations` does: an item is a joint and a
 * side with the ids of the entries that named it, newest first. Nothing is ranked by how much it
 * hurt, and nothing is concluded (ADR-11; AGENTS.md rule 1).
 *
 * **Nothing it names may be outside what it was given.** `readJoints` drops a view naming an entry
 * the projection did not hold, or holding it under another joint, and a suggestion for a joint and
 * side she never logged. What fails is dropped silently (AGENTS.md rule 7).
 *
 * @module
 */
import { z } from 'zod';

/** One joint symptom in the `joints` projection: which joint, which side, when. */
export interface ProjectedJointEntry {
  readonly id: string;
  /** Milliseconds: the plugin has no clock. */
  readonly at: number;
  readonly joint: string;
  readonly side: string;
}

/** The `joints` projection: what a joints plugin reads, and all it reads. */
export interface JointsProjection {
  readonly entries: readonly ProjectedJointEntry[];
}

/** What the app sends a joints plugin: the log to describe, or an entry to log again. */
export type JointsEvent =
  { readonly type: 'log' } | { readonly type: 'again'; readonly entry: string };

const id = z.string().min(1).max(64);
const word = z.string().regex(/^[a-z_]{1,16}$/);

/** One joint and side in the log, with the entries that named it, newest first. */
export interface JointItem {
  node: 'joint';
  joint: string;
  side: string;
  entries: string[];
}

/** A joints view: the log, one item per joint and side, the most recently logged first. */
export interface JointsView {
  view: 'log';
  items: JointItem[];
}

/** The `joints` vocabulary's view, strict. */
export const jointsViewSchema: z.ZodType<JointsView> = z
  .object({
    view: z.literal('log'),
    items: z
      .array(
        z
          .object({
            node: z.literal('joint'),
            joint: word,
            side: word,
            entries: z.array(id).min(1).max(500),
          })
          .strict(),
      )
      .max(64),
  })
  .strict();

/** What a joints plugin may suggest: the app's form, opened at a joint and side; she rates it. */
export interface JointSuggestion {
  kind: 'joint_symptom';
  joint: string;
  side: string;
}

/** The `joints` vocabulary's suggestion, strict. It carries no rating: that is hers to give. */
export const jointSuggestionSchema: z.ZodType<JointSuggestion> = z
  .object({ kind: z.literal('joint_symptom'), joint: word, side: word })
  .strict();

/**
 * A plugin's output as the app may use it: a view whose every entry the projection held under the
 * joint and side it is shown under, and a suggestion for a joint and side she logged; otherwise
 * `null`.
 */
export function readJoints(
  output: { readonly view: unknown; readonly suggestion: unknown },
  projection: JointsProjection,
): { readonly view: JointsView | null; readonly suggestion: JointSuggestion | null } {
  const held = new Map(projection.entries.map((entry) => [entry.id, entry]));
  const logged = new Set(projection.entries.map((entry) => `${entry.joint}/${entry.side}`));

  const view = jointsViewSchema.safeParse(output.view);
  const viewOk =
    view.success &&
    view.data.items.every((item) =>
      item.entries.every((each) => {
        const entry = held.get(each);
        return entry !== undefined && entry.joint === item.joint && entry.side === item.side;
      }),
    );

  const suggestion = jointSuggestionSchema.safeParse(output.suggestion);
  const suggestionOk =
    suggestion.success && logged.has(`${suggestion.data.joint}/${suggestion.data.side}`);

  return {
    view: viewOk ? view.data : null,
    suggestion: suggestionOk ? suggestion.data : null,
  };
}
