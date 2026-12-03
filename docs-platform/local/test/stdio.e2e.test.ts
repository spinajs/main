import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PRIVATE_WORD, UNTRACKED_WORD, createFixtureRepo, type FixtureRepo } from './support/fixture-repo.ts';
import { connectStdio, isErrorResult, textOf, waitUntilReady, type StdioSession } from './support/stdio-client.ts';

describe('stdio server end to end', () => {
  let repo: FixtureRepo;
  let cacheDir: string;
  let session: StdioSession;

  beforeAll(async () => {
    repo = await createFixtureRepo();
    cacheDir = await mkdtemp(join(tmpdir(), 'dl-cache-'));
    session = await connectStdio(['--repo', repo.root, '--cache-dir', cacheDir, '--no-watch']);
    await waitUntilReady(session.client);
  }, 90_000);

  afterAll(async () => {
    await session.client.close();
    await repo.dispose();
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('initializes as spinajs-docs at the repository head', () => {
    const version = session.client.getServerVersion();
    expect(version?.name).toBe('spinajs-docs');
    expect(version?.version).toContain(repo.git('rev-parse', 'HEAD').trim().slice(0, 12));
  });

  it('lists the four read tools, execute and the docs:// resources', async () => {
    const { tools } = await session.client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(['execute', 'get_page', 'get_section', 'list_packages', 'search_docs']);
    const { resources } = await session.client.listResources();
    expect(resources).toHaveLength(9);
  });

  it('searches and cites the file and the GitHub URL', async () => {
    const text = textOf(await session.client.callTool({ name: 'search_docs', arguments: { query: 'register service' } }));
    expect(text).toContain('id: di/01-registering-services');
    expect(text).toContain('File: docs/di/01-registering-services.md');
    expect(text).toContain('GitHub: https://github.com/acme/docs/blob/main/docs/di/01-registering-services.md');
    expect(text).not.toContain('docs.example.com');
  });

  it('reads a section with its anchor in the GitHub URL', async () => {
    const text = textOf(await session.client.callTool({ name: 'get_section', arguments: { id: 'di/04-lifetimes', section: 'singleton' } }));
    expect(text).toContain('GitHub: https://github.com/acme/docs/blob/main/docs/di/04-lifetimes.md#singleton');
    expect(text).toContain('every resolve returns the same singleton');
  });

  it('never serves private or untracked pages', async () => {
    for (const word of [PRIVATE_WORD, UNTRACKED_WORD]) {
      expect(textOf(await session.client.callTool({ name: 'search_docs', arguments: { query: word } }))).toContain('No results');
    }
    expect(isErrorResult(await session.client.callTool({ name: 'get_page', arguments: { id: 'superpowers/plans/secret' } }))).toBe(true);
    expect(isErrorResult(await session.client.callTool({ name: 'get_page', arguments: { id: 'di/90-draft' } }))).toBe(true);
  });

  it('logs to stderr and keeps the index in the given cache folder', async () => {
    expect(session.stderr()).toContain('[spinajs-docs] info docs index ready: 9 pages');
    expect((await readdir(cacheDir)).filter((name) => /^[0-9a-f]{32}$/.test(name))).toHaveLength(1);
  });
});
