import { FIXTURE_PAGE_COUNT } from '@docs-platform/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { builderFingerprint, readDocsSnapshot } from '../src/content-key.ts';
import { PRIVATE_WORD, UNTRACKED_WORD, createFixtureRepo, type FixtureRepo } from './support/fixture-repo.ts';

describe('readDocsSnapshot', () => {
  let repo: FixtureRepo;

  beforeEach(async () => {
    repo = await createFixtureRepo();
  });

  afterEach(async () => {
    await repo.dispose();
  });

  it('reads tracked pages only, never the private folders or untracked drafts', async () => {
    const { files, key } = await readDocsSnapshot(repo.root, 'fp');
    expect(files).toHaveLength(FIXTURE_PAGE_COUNT);
    expect(files.some((file) => file.sourcePath.startsWith('superpowers/') || file.sourcePath.startsWith('plans/'))).toBe(false);
    expect(JSON.stringify(files)).not.toMatch(new RegExp(`${PRIVATE_WORD}|${UNTRACKED_WORD}`));
    expect(key).toMatch(/^[0-9a-f]{32}$/);
  });

  it('keeps the key when only private or untracked files change', async () => {
    const before = (await readDocsSnapshot(repo.root, 'fp')).key;
    await repo.write('docs/superpowers/plans/secret.md', '# Changed secret\n');
    await repo.write('docs/plans/new.md', '# New plan\n');
    await repo.write('docs/di/90-draft.md', '# Changed draft\n');
    expect((await readDocsSnapshot(repo.root, 'fp')).key).toBe(before);
  });

  it('changes the key when a tracked page changes in the working tree', async () => {
    const before = (await readDocsSnapshot(repo.root, 'fp')).key;
    await repo.write('docs/di/04-lifetimes.md', '# Lifetimes\n\nEdited by the docs hook.\n');
    expect((await readDocsSnapshot(repo.root, 'fp')).key).not.toBe(before);
  });

  it('changes the key when the builder fingerprint changes', async () => {
    expect((await readDocsSnapshot(repo.root, 'a')).key).not.toBe((await readDocsSnapshot(repo.root, 'b')).key);
  });
});

describe('builderFingerprint', () => {
  it('is a stable 16-character hex string', async () => {
    const first = await builderFingerprint();
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(await builderFingerprint()).toBe(first);
  });
});
