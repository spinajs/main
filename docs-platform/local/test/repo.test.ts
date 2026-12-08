import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readRepoInfo, toWebUrl } from '../src/repo.ts';
import { createFixtureRepo, type FixtureRepo } from './support/fixture-repo.ts';

describe('toWebUrl', () => {
  it.each([
    ['https://github.com/spinajs/main.git', 'https://github.com/spinajs/main'],
    ['git@github.com:spinajs/main.git', 'https://github.com/spinajs/main'],
    ['ssh://git@github.com/spinajs/main', 'https://github.com/spinajs/main'],
    ['https://github.com/spinajs/main/', 'https://github.com/spinajs/main'],
    ['', undefined],
    ['file:///c/repos/main', undefined],
  ])('%s -> %s', (remote, expected) => {
    expect(toWebUrl(remote)).toBe(expected);
  });
});

describe('readRepoInfo', () => {
  let repo: FixtureRepo;

  beforeEach(async () => {
    repo = await createFixtureRepo();
  });

  afterEach(async () => {
    await repo.dispose();
  });

  it('reads the root, branch, head and web url', async () => {
    const info = await readRepoInfo(resolve(repo.root, 'docs'));
    expect(resolve(info.root)).toBe(resolve(repo.root));
    expect(info.ref).toBe('main');
    expect(info.head).toMatch(/^[0-9a-f]{40}$/);
    expect(info.webUrl).toBe('https://github.com/acme/docs');
  });

  it('uses the commit as ref on a detached head and honours an explicit repo url', async () => {
    repo.git('checkout', '--quiet', '--detach');
    const info = await readRepoInfo(repo.root, 'https://git.example.com/team/docs');
    expect(info.ref).toBe(info.head);
    expect(info.webUrl).toBe('https://git.example.com/team/docs');
  });
});
