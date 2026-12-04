import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { readSiteSettings, resolveRepoRef } from '../src/env.ts';

const siteDir = resolve('/sandbox/repo/docs-platform/site');
const git = promisify(execFile);

describe('readSiteSettings', () => {
  it('defaults to the repository two folders up and the placeholder origin', () => {
    expect(readSiteSettings({}, siteDir)).toEqual({
      repoRoot: resolve('/sandbox/repo'),
      docsDir: join(resolve('/sandbox/repo'), 'docs'),
      outDir: undefined,
      astroCacheDir: undefined,
      siteOrigin: 'https://docs.example.com',
      repoUrl: 'https://github.com/spinajs/main',
      editBranch: 'v4',
      mermaid: 'svg',
      mermaidCacheDir: join(siteDir, 'node_modules/.cache/docs-mermaid'),
    });
  });

  it('takes overrides from the environment', () => {
    const settings = readSiteSettings(
      { DOCS_REPO_ROOT: '/sandbox/other', DOCS_SITE_ORIGIN: 'https://docs.test/', DOCS_REPO_URL: 'https://git.test/x/', DOCS_EDIT_BRANCH: '', DOCS_OUT_DIR: '/sandbox/out' },
      siteDir,
    );
    expect(settings).toMatchObject({ repoRoot: resolve('/sandbox/other'), siteOrigin: 'https://docs.test', repoUrl: 'https://git.test/x', editBranch: undefined, outDir: '/sandbox/out' });
  });

  it('accepts DOCS_MERMAID=source and rejects unknown modes', () => {
    expect(readSiteSettings({ DOCS_MERMAID: 'source' }, siteDir).mermaid).toBe('source');
    expect(() => readSiteSettings({ DOCS_MERMAID: 'png' }, siteDir)).toThrow('DOCS_MERMAID');
  });
});

describe('resolveRepoRef', () => {
  it('prefers DOCS_REPO_REF', async () => {
    expect(await resolveRepoRef({ DOCS_REPO_REF: 'v4' }, '/sandbox/none')).toBe('v4');
  });

  it('falls back to the commit at HEAD', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ds-site-ref-'));
    try {
      await writeFile(join(root, 'a.txt'), 'a');
      await git('git', ['init', '-q'], { cwd: root });
      await git('git', ['add', 'a.txt'], { cwd: root });
      await git('git', ['-c', 'user.email=t@t.test', '-c', 'user.name=t', 'commit', '-q', '-m', 'a'], { cwd: root });
      expect(await resolveRepoRef({}, root)).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
