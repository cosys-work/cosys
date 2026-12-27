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
const id = z.string().min(1).max(64);
const word = z.string().regex(/^[a-z_]{1,16}$/);
/** The `joints` vocabulary's view, strict. */
export const jointsViewSchema = z
    .object({
    view: z.literal('log'),
    items: z
        .array(z
        .object({
        node: z.literal('joint'),
        joint: word,
        side: word,
        entries: z.array(id).min(1).max(500),
    })
        .strict())
        .max(64),
})
    .strict();
/** The `joints` vocabulary's suggestion, strict. It carries no rating: that is hers to give. */
export const jointSuggestionSchema = z
    .object({ kind: z.literal('joint_symptom'), joint: word, side: word })
    .strict();
/**
 * A plugin's output as the app may use it: a view whose every entry the projection held under the
 * joint and side it is shown under, and a suggestion for a joint and side she logged; otherwise
 * `null`.
 */
export function readJoints(output, projection) {
    const held = new Map(projection.entries.map((entry) => [entry.id, entry]));
    const logged = new Set(projection.entries.map((entry) => `${entry.joint}/${entry.side}`));
    const view = jointsViewSchema.safeParse(output.view);
    const viewOk = view.success &&
        view.data.items.every((item) => item.entries.every((each) => {
            const entry = held.get(each);
            return entry !== undefined && entry.joint === item.joint && entry.side === item.side;
        }));
    const suggestion = jointSuggestionSchema.safeParse(output.suggestion);
    const suggestionOk = suggestion.success && logged.has(`${suggestion.data.joint}/${suggestion.data.side}`);
    return {
        view: viewOk ? view.data : null,
        suggestion: suggestionOk ? suggestion.data : null,
    };
}
