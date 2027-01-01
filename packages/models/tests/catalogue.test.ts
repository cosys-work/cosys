import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { hostsOf, isPinned, type Model, modelBytes, MODELS, runBytes, type ServedFile } from '../src/index.ts';

const served: readonly Model<ServedFile>[] = MODELS.map((model) => ({ ...model, files: model.files.map((file) => ({ ...file, url: `https://models.example.org/${file.name}` })) }));

describe('the catalogue', () => {
  it('pins every file to a digest and a commit', () => {
    expect(served.every(isPinned)).toBe(true);
    for (const { source } of MODELS.flatMap(({ files }) => files)) expect(source.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(hostsOf(served)).toEqual(['models.example.org']);
  });

  it('has one id for each model, and extends only models it has', () => {
    const ids = MODELS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { extends: base } of MODELS) if (base !== undefined) expect(ids).toContain(base);
  });

  it('counts what it takes to run a model that adds to another', () => {
    const [gemma, projector] = MODELS;
    expect(runBytes(gemma!, MODELS)).toBe(modelBytes(gemma!));
    expect(runBytes(projector!, MODELS)).toBe(modelBytes(gemma!) + modelBytes(projector!));
  });

  it('names no host', () => {
    const src = join(import.meta.dirname, '../src');
    for (const name of readdirSync(src)) expect(readFileSync(join(src, name), 'utf8'), name).not.toMatch(/https?:\/\/[a-z0-9]/);
  });
});
