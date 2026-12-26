import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runBuildIndexCli } from '../src/build-index-cli.ts';
import { DEFAULT_SITE_ORIGIN } from '../src/site-origin.ts';
import { createTempRepo, type TempRepo } from './support/temp-repo.ts';

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '../bin/build-index.mjs');

describe('build-index CLI', () => {
  let repo: TempRepo;

  beforeEach(async () => {
    repo = await createTempRepo();
    await repo.write('docs/di/README.md', '# DI\n');
    repo.git('add', '.');
    repo.git('commit', '--quiet', '-m', 'docs');
  });

  afterEach(async () => {
    await repo.dispose();
  });

  it('writes the index and takes the origin from DOCS_SITE_ORIGIN', async () => {
    const lines: string[] = [];
    const out = join(repo.root, 'out', 'docs-index.json');
    const code = await runBuildIndexCli(['--repo', repo.root, '--out', out], {
      env: { DOCS_SITE_ORIGIN: 'https://docs.test' },
      log: (line) => lines.push(line),
    });
    const written: unknown = JSON.parse(await readFile(out, 'utf8'));
    expect(code).toBe(0);
    expect(written).toMatchObject({ version: 1, siteOrigin: 'https://docs.test', pages: [{ id: 'di' }] });
    expect(lines.join('\n')).toMatch(/1 pages/);
  });

  it('prefers the --site-origin flag', async () => {
    const out = join(repo.root, 'docs-index.json');
    await runBuildIndexCli(['--repo', repo.root, '--out', out, '--site-origin', 'https://flag.test'], {
      env: { DOCS_SITE_ORIGIN: 'https://env.test' },
      log: () => undefined,
    });
    expect(JSON.parse(await readFile(out, 'utf8'))).toMatchObject({ siteOrigin: 'https://flag.test' });
  });

  it('falls back to the shared default origin', async () => {
    const out = join(repo.root, 'default-origin.json');
    await runBuildIndexCli(['--repo', repo.root, '--out', out], { env: {}, log: () => undefined });
    expect(JSON.parse(await readFile(out, 'utf8'))).toMatchObject({ siteOrigin: DEFAULT_SITE_ORIGIN });
  });

  it('prints usage and exits 2 without --repo or --out', async () => {
    const lines: string[] = [];
    expect(await runBuildIndexCli([], { env: {}, log: (line) => lines.push(line) })).toBe(2);
    expect(lines[0]).toMatch(/usage/);
  });

  it('runs through the node bin', { timeout: 30_000 }, () => {
    const out = join(repo.root, 'bin-out.json');
    const result = spawnSync(process.execPath, [BIN, '--repo', repo.root, '--out', out], { encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
