import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { assertPackageInputs, buildBundle, forbiddenInputs } from '../src/bundle.ts';

describe('assertPackageInputs', () => {
  it('accepts package-mode modules and dependencies', () => {
    expect(() => {
      assertPackageInputs(['../local/src/packaged/main.ts', '..\\core\\src\\server\\server.ts', '../model/src/site-origin.ts', '../node_modules/zod/index.js']);
    }).not.toThrow();
  });

  it('refuses any other module of the repository, listed as checkout-only or not', () => {
    expect(() => {
      assertPackageInputs(['../local/src/packaged/main.ts', '../local/src/repo.ts']);
    }).toThrow(/checkout-only modules: \.\.\/local\/src\/repo\.ts$/);
    expect(() => {
      assertPackageInputs(['../model/src/files.ts', '../local/src/watch.ts']);
    }).toThrow(/files\.ts.*watch\.ts/);
  });
});

describe('forbiddenInputs', () => {
  it('flags checkout-only modules with either slash style', () => {
    expect(forbiddenInputs(['../local/src/serve.ts', '..\\local\\src\\watch.ts', '../model/src/build-index.ts'])).toEqual([
      '..\\local\\src\\watch.ts',
      '../model/src/build-index.ts',
    ]);
  });
});

describe('buildBundle', () => {
  let out = '';
  afterAll(async () => {
    await rm(out, { recursive: true, force: true });
  });

  it('writes main.js and worker-entry.js side by side without checkout-only code', async () => {
    out = await mkdtemp(join(tmpdir(), 'dp-bundle-'));
    const { inputs } = await buildBundle(out);
    await expect(stat(join(out, 'main.js'))).resolves.toBeTruthy();
    await expect(stat(join(out, 'worker-entry.js'))).resolves.toBeTruthy();
    expect(forbiddenInputs(inputs)).toEqual([]);
    expect(inputs.some((input) => input.includes('quickjs-wasmfile'))).toBe(false);
  });
});
