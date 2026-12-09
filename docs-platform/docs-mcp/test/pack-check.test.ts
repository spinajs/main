import { describe, expect, it } from 'vitest';

import { PACK_BUDGET, checkPackResult, parsePackJson } from '../src/pack-check.ts';
import { PACKAGE_PACK_BUDGET } from '../src/package-index.ts';

const MIB = 1024 * 1024;
const good = {
  filename: 'spinajs-docs-mcp-4.1.0.tgz',
  size: 6 * MIB,
  unpackedSize: 25 * MIB,
  files: ['package.json', 'README.md', 'LICENSE', 'bin/spinajs-docs-mcp.mjs', 'dist/main.js', 'dist/worker-entry.js', 'index/manifest.json', 'index/pages-000.json', 'index/search.json'].map(
    (path) => ({ path, size: 1 }),
  ),
};

describe('parsePackJson', () => {
  it('reads the single entry npm pack --json prints', () => {
    expect(parsePackJson(JSON.stringify([good])).filename).toBe('spinajs-docs-mcp-4.1.0.tgz');
  });

  it('refuses anything else', () => {
    expect(() => parsePackJson('[]')).toThrow(/npm pack --json/);
  });
});

describe('PACK_BUDGET', () => {
  it('leaves room for an index as large as the index pack budget allows', () => {
    expect(PACK_BUDGET.unpackedBytes).toBeGreaterThan(PACKAGE_PACK_BUDGET.pagesBytes + PACKAGE_PACK_BUDGET.searchBytes);
  });
});

describe('checkPackResult', () => {
  it('accepts the expected layout inside the budget', () => {
    expect(checkPackResult(good)).toEqual([]);
  });

  it('reports size overruns', () => {
    const problems = checkPackResult({ ...good, size: PACK_BUDGET.tarballBytes + 1, unpackedSize: PACK_BUDGET.unpackedBytes + 1 });
    expect(problems).toHaveLength(2);
  });

  it('reports unexpected and private files', () => {
    const problems = checkPackResult({
      ...good,
      files: [...good.files, { path: 'src/main.ts', size: 1 }, { path: 'index/superpowers-plan.json', size: 1 }, { path: 'dist/main.js.map', size: 1 }],
    });
    expect(problems.join('\n')).toMatch(/src\/main\.ts/);
    expect(problems.join('\n')).toMatch(/superpowers/);
    expect(problems.join('\n')).toMatch(/main\.js\.map/);
  });
});
