import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDocsIndexFromRepo } from '../src/build-index.ts';
import { createTempRepo, type TempRepo } from './support/temp-repo.ts';

describe('buildDocsIndexFromRepo', () => {
  let repo: TempRepo;

  beforeEach(async () => {
    repo = await createTempRepo();
    await repo.write('docs/README.md', '# Docs\n');
    await repo.write('docs/di/01-registering-services.md', '# Registering services\n\n## How it works\n');
    repo.git('add', '.');
    repo.git('commit', '--quiet', '-m', 'docs');
  });

  afterEach(async () => {
    await repo.dispose();
  });

  it('indexes tracked pages only and never the private folders', async () => {
    await repo.write('docs/superpowers/plans/2026-12-03-secret.md', '# Secret plan\n');
    await repo.write('docs/plans/roadmap.md', '# Roadmap\n');
    await repo.write('docs/di/02-draft.md', '# Draft\n');

    const index = await buildDocsIndexFromRepo(repo.root, { siteOrigin: 'https://docs.example.com' });

    expect(index.pages.map((page) => page.id)).toEqual(['di/01-registering-services', 'index']);
    expect(JSON.stringify(index)).not.toMatch(/superpowers|roadmap|Secret plan|Draft/);
  });

  it('keeps private folders out when they are gitignored too', async () => {
    await repo.write('.gitignore', 'docs/superpowers/\ndocs/plans/\n');
    await repo.write('docs/superpowers/notes.md', '# Notes\n');
    const index = await buildDocsIndexFromRepo(repo.root, { siteOrigin: 'https://docs.example.com' });
    expect(index.pages.some((page) => page.sourcePath.startsWith('superpowers/'))).toBe(false);
  });

  it('never indexes a private file even when it is force-tracked', async () => {
    await repo.write('docs/superpowers/forced.md', '# Forced\n');
    await repo.write('docs/plans/forced.md', '# Forced plan\n');
    repo.git('add', '-f', 'docs/superpowers/forced.md', 'docs/plans/forced.md');
    repo.git('commit', '--quiet', '-m', 'forced');

    const index = await buildDocsIndexFromRepo(repo.root, { siteOrigin: 'https://docs.example.com' });

    expect(index.pages.map((page) => page.id)).toEqual(['di/01-registering-services', 'index']);
    expect(JSON.stringify(index)).not.toMatch(/Forced/);
  });

  it('records the HEAD commit and the generation time', async () => {
    const index = await buildDocsIndexFromRepo(repo.root, {
      siteOrigin: 'https://docs.example.com',
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(index.commit).toBe(repo.git('rev-parse', 'HEAD').trim());
    expect(index.generatedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});
