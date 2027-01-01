/**
 * The models, with their sizes and digests.
 *
 * @module
 */

import type { FileSource, Model, ModelFile, ModelInput } from './model.ts';

/** A model in the catalogue: what it reads, and where each file was published. */
export interface CatalogueModel extends Model<ModelFile & { readonly source: FileSource }> {
  readonly reads: readonly ModelInput[];
}

const GEMMA = 'gemma-4-e2b-it-q4_0';

/**
 * One model in two downloads: Gemma 4 E2B for text, and its projector, which lets the same model read
 * images and sound. The digests are the registry's own, read at the commit each file is pinned at.
 */
export const MODELS: readonly CatalogueModel[] = [
  {
    // Google's quantisation-aware Q4_0 build: one GGUF file, with its tokenizer and chat template inside.
    id: GEMMA,
    label: 'Gemma 4 E2B',
    reads: ['text'],
    files: [
      {
        role: 'model',
        name: 'gemma-4-E2B_q4_0-it.gguf',
        bytes: 3_349_516_256,
        sha256: 'fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634',
        source: {
          repository: 'google/gemma-4-E2B-it-qat-q4_0-gguf',
          revision: '675cff42a74c774d6cb76f76d8eacb49b48c9b93',
          path: 'gemma-4-E2B_q4_0-it.gguf',
        },
      },
    ],
  },
  {
    // The llama.cpp project's 8-bit build of Google's projector: 557 MB against 987 MB at 16 bits.
    id: 'gemma-4-e2b-it-mmproj-q8_0',
    label: 'Gemma 4 E2B, images and sound',
    reads: ['image', 'sound'],
    extends: GEMMA,
    files: [
      {
        role: 'mmproj',
        name: 'mmproj-gemma-4-E2B-it-Q8_0.gguf',
        bytes: 557_368_064,
        sha256: '9406f99c16d68cda4f1f0552192dcc99021ea1fc6d2fd50b1dc3ccf30d04b292',
        source: {
          repository: 'ggml-org/gemma-4-E2B-it-GGUF',
          revision: 'b4243c156154b6dca9324415f8c7ccc098b4aed1',
          path: 'mmproj-gemma-4-E2B-it-Q8_0.gguf',
        },
      },
    ],
  },
];

/** The licence of every model in the list, and the file name to serve it under beside them. */
export const LICENCE: { readonly name: string; readonly file: string } = {
  name: 'Apache License 2.0',
  file: 'LICENSE',
};
