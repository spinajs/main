import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { areaOf, limitBreaches, softWarnings, summarizeDist, type DistSummary } from '../src/budget.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('budget', () => {
  it('sorts dist files into areas', () => {
    expect(['index.html', 'di/index.html', 'di/README.md', 'pagefind/x.pf_fragment', '_astro/a.js', '_llms-txt/di.txt', 'llms-full.txt', 'sitemap-0.xml'].map(areaOf)).toEqual([
      'html',
      'html',
      'markdown',
      'pagefind',
      'assets',
      'llms',
      'llms',
      'other',
    ]);
  });

  it('summarizes a dist folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ds-budget-'));
    dirs.push(dir);
    await mkdir(join(dir, 'di'), { recursive: true });
    await writeFile(join(dir, 'di/index.html'), 'x'.repeat(10));
    await writeFile(join(dir, 'llms-full.txt'), 'y'.repeat(30));
    expect(await summarizeDist(dir)).toEqual({
      files: 2,
      bytes: 40,
      largest: { path: 'llms-full.txt', bytes: 30 },
      byArea: { html: { files: 1, bytes: 10 }, llms: { files: 1, bytes: 30 } },
    });
  });

  it('flags Cloudflare limit breaches and soft warnings', () => {
    const summary: DistSummary = { files: 20_001, bytes: 600 * 1024 * 1024, largest: { path: 'llms-full.txt', bytes: 26 * 1024 * 1024 }, byArea: {} };
    expect(limitBreaches(summary)).toEqual(['20001 files exceed 20000', 'llms-full.txt is 27262976 bytes, over 26214400']);
    expect(softWarnings(summary, 700)).toEqual(['build took 700 s, over 600 s', 'dist is 629145600 bytes, over 524288000']);
  });
});
