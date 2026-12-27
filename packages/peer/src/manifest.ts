import { bytesToHex, concatBytes, hexToBytes, sha256, utf8 } from './deps.ts';

/**
 * **A derived artifact's inputs, and the erasure lookup** (ADR-27 §3, rule 2; PLAN M28-2). A large
 * artifact (an aggregate over a segment, a trained model) cannot name each input with `reads`, so
 * its manifest carries a Merkle root over the input row ids, and the unit that holds the artifact
 * keeps the id list beside it. When an erasure request arrives, that unit answers whether a row was
 * an input (`wasInput`) and can prove it: the proof checks against the root the artifact's own row
 * carries (`verifyInclusion`), so whoever asked need not take the answer on trust.
 *
 * The tree: ids sorted and taken once; a leaf is `H(LEAF ‖ id)`, a node `H(NODE ‖ left ‖ right)`,
 * and a level's odd last node goes up unchanged. Distinct prefixes keep a leaf from passing for a
 * node. No input set is the root of `EMPTY`.
 */
const LEAF = utf8('cosys-manifest/leaf/v1');
const NODE = utf8('cosys-manifest/node/v1');
const EMPTY = utf8('cosys-manifest/empty/v1');

const leaf = (id: string) => sha256(concatBytes([LEAF, utf8(id)]));
const node = (left: Uint8Array, right: Uint8Array) => sha256(concatBytes([NODE, left, right]));
const ordered = (ids: readonly string[]) => [...new Set(ids)].sort();

function levels(ids: readonly string[]): Uint8Array[][] {
  const out: Uint8Array[][] = [ordered(ids).map(leaf)];
  while (out[out.length - 1]!.length > 1) {
    const below = out[out.length - 1]!;
    const above: Uint8Array[] = [];
    for (let i = 0; i < below.length; i += 2)
      above.push(i + 1 < below.length ? node(below[i]!, below[i + 1]!) : below[i]!);
    out.push(above);
  }
  return out;
}

/** The root over `ids`, lowercase hex: what an input manifest's `root` holds. */
export function manifestRoot(ids: readonly string[]): string {
  if (ids.length === 0) return bytesToHex(sha256(EMPTY));
  return bytesToHex(levels(ids).at(-1)![0]!);
}

/** One step of a proof: the sibling's hash, and the side it sits on. */
export interface ProofStep {
  readonly side: 'left' | 'right';
  readonly hash: string;
}

/** The proof that `id` is among `ids`, or `null` when it is not. */
export function inclusionProof(ids: readonly string[], id: string): readonly ProofStep[] | null {
  let index = ordered(ids).indexOf(id);
  if (index < 0) return null;
  const proof: ProofStep[] = [];
  for (const level of levels(ids).slice(0, -1)) {
    const sibling = index % 2 === 0 ? index + 1 : index - 1;
    if (sibling < level.length)
      proof.push({ side: index % 2 === 0 ? 'right' : 'left', hash: bytesToHex(level[sibling]!) });
    index = Math.floor(index / 2);
  }
  return proof;
}

/** Whether `proof` takes `id` to `root`. */
export function verifyInclusion(root: string, id: string, proof: readonly ProofStep[]): boolean {
  let hash = leaf(id);
  for (const step of proof) {
    const sibling = hexToBytes(step.hash);
    hash = step.side === 'right' ? node(hash, sibling) : node(sibling, hash);
  }
  return bytesToHex(hash) === root;
}

/**
 * The holder's answer to "was this row an input" (ADR-27 §3, rule 2), from the id list it keeps
 * beside the artifact: no, or yes with the proof against the artifact's root.
 */
export function wasInput(
  inputs: readonly string[],
  id: string,
):
  | { readonly input: false }
  | { readonly input: true; readonly root: string; readonly proof: readonly ProofStep[] } {
  const proof = inclusionProof(inputs, id);
  return proof === null ? { input: false } : { input: true, root: manifestRoot(inputs), proof };
}
