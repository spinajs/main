import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Client } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createFixtureRepo, type FixtureRepo } from './support/fixture-repo.ts';
import { waitForStderr } from './support/process.ts';
import { SERVER_BIN, connectStdio, textOf, waitUntilReady } from './support/stdio-client.ts';

async function searchText(client: Client, query: string): Promise<string> {
  return textOf(await client.callTool({ name: 'search_docs', arguments: { query } }));
}

async function waitForHit(client: Client, query: string, pageId: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await searchText(client, query)).includes(`id: ${pageId}`)) {
    if (Date.now() > deadline) throw new Error(`"${query}" never found ${pageId}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

describe('freshness and shutdown', () => {
  let repo: FixtureRepo;
  let cacheDir: string;

  beforeEach(async () => {
    repo = await createFixtureRepo();
    cacheDir = await mkdtemp(join(tmpdir(), 'dl-cache-'));
  });

  afterEach(async () => {
    await repo.dispose();
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('rebuilds after a tracked edit, ignores private and untracked pages, and picks up a page once git tracks it', async () => {
    const { client } = await connectStdio(['--repo', repo.root, '--cache-dir', cacheDir]);
    await waitUntilReady(client);

    await repo.write('docs/superpowers/plans/secret.md', '# Secret\n\nwombatword\n');
    await repo.write('docs/di/91-new.md', '# New page\n\nplatypusword\n');
    await repo.write('docs/di/04-lifetimes.md', '# Lifetimes\n\n## Scoped\n\nquokkaword lives here.\n');
    await waitForHit(client, 'quokkaword', 'di/04-lifetimes');
    expect(await searchText(client, 'wombatword')).toContain('No results');
    expect(await searchText(client, 'platypusword')).toContain('No results');

    repo.git('add', 'docs/di/91-new.md');
    await waitForHit(client, 'platypusword', 'di/91-new');
    await client.close();
  }, 180_000);

  it('exits when its stdin closes', async () => {
    const child = spawn(process.execPath, [SERVER_BIN, '--repo', repo.root, '--cache-dir', cacheDir], { stdio: ['pipe', 'ignore', 'pipe'] });
    await waitForStderr(child, /docs index ready/);
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', resolve);
    });
    child.stdin.end();
    const code = await Promise.race([exited, new Promise<never>((_, reject) => setTimeout(() => { reject(new Error('still running 10 s after stdin closed')); }, 10_000))]);
    expect(code).toBe(0);
  }, 90_000);
});
