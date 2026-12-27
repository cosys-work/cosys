/** The root over `ids`, lowercase hex: what an input manifest's `root` holds. */
export declare function manifestRoot(ids: readonly string[]): string;
/** One step of a proof: the sibling's hash, and the side it sits on. */
export interface ProofStep {
    readonly side: 'left' | 'right';
    readonly hash: string;
}
/** The proof that `id` is among `ids`, or `null` when it is not. */
export declare function inclusionProof(ids: readonly string[], id: string): readonly ProofStep[] | null;
/** Whether `proof` takes `id` to `root`. */
export declare function verifyInclusion(root: string, id: string, proof: readonly ProofStep[]): boolean;
/**
 * The holder's answer to "was this row an input" (ADR-27 §3, rule 2), from the id list it keeps
 * beside the artifact: no, or yes with the proof against the artifact's root.
 */
export declare function wasInput(inputs: readonly string[], id: string): {
    readonly input: false;
} | {
    readonly input: true;
    readonly root: string;
    readonly proof: readonly ProofStep[];
};
