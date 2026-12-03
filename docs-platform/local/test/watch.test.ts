import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLogger } from '../src/log.ts';
import { DocsWatcher, isIndexRelevant, nodeWatchDir, type WatchDir } from '../src/watch.ts';

describe('isIndexRelevant', () => {
  it.each([
    ['di/01-registering-services.md', true],
    ['di\\01-registering-services.md', true],
    ['superpowers/plans/x.md', false],
    ['superpowers\\x.md', false],
    ['plans/roadmap.md', false],
    ['di/diagram.png', false],
    [null, true],
  ])('%s -> %s', (filename, expected) => {
    expect(isIndexRelevant(filename)).toBe(expected);
  });
});

describe('DocsWatcher', () => {
  const listeners = new Map<string, (filename: string | null) => void>();
  const errors: ((error: Error) => void)[] = [];
  let closed: number;
  let changes: number;
  let lines: string[];

  const fakeWatchDir: WatchDir = (dir, _recursive, listener, onError) => {
    listeners.set(dir, listener);
    errors.push(onError);
    return {
      close: () => {
        closed += 1;
      },
    };
  };

  const fire = (dir: string, filename: string | null): void => {
    const listener = listeners.get(dir);
    if (!listener) throw new Error(`no watcher on ${dir}`);
    listener(filename);
  };

  const watcher = (): DocsWatcher =>
    new DocsWatcher({
      docsDir: 'repo/docs',
      gitIndexFile: 'repo/.git/index',
      onChange: () => {
        changes += 1;
      },
      log: createLogger((text) => lines.push(text)),
      watchDir: fakeWatchDir,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    listeners.clear();
    errors.length = 0;
    closed = 0;
    changes = 0;
    lines = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces relevant docs events into one change', () => {
    watcher().start();
    fire('repo/docs', 'di/a.md');
    fire('repo/docs', 'di/b.md');
    vi.advanceTimersByTime(1999);
    fire('repo/docs', 'di/c.md');
    vi.advanceTimersByTime(1999);
    expect(changes).toBe(0);
    vi.advanceTimersByTime(1);
    expect(changes).toBe(1);
  });

  it('ignores private and non-Markdown events', () => {
    watcher().start();
    fire('repo/docs', 'superpowers/plans/x.md');
    fire('repo/docs', 'plans/y.md');
    fire('repo/docs', 'di/image.png');
    vi.advanceTimersByTime(10_000);
    expect(changes).toBe(0);
  });

  it('reacts to the git index file only', () => {
    watcher().start();
    fire('repo/.git', 'HEAD');
    vi.advanceTimersByTime(10_000);
    expect(changes).toBe(0);
    fire('repo/.git', 'index');
    vi.advanceTimersByTime(2000);
    expect(changes).toBe(1);
  });

  it('closes both watchers and cancels a pending change', () => {
    const subject = watcher();
    subject.start();
    fire('repo/docs', 'di/a.md');
    subject.close();
    vi.advanceTimersByTime(10_000);
    expect(changes).toBe(0);
    expect(closed).toBe(2);
  });

  it('logs a warning when a watcher fails', () => {
    watcher().start();
    errors[0]?.(new Error('EPERM'));
    expect(lines.join('')).toContain('docs watcher stopped: EPERM');
  });
});

describe('nodeWatchDir', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dl-watch-'));
    await mkdir(join(dir, 'di'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reports a change in a subfolder', async () => {
    let handle: { close(): void } | undefined;
    const seen = new Promise<string | null>((resolve, reject) => {
      handle = nodeWatchDir(dir, true, resolve, reject);
    });
    await writeFile(join(dir, 'di', 'page.md'), '# Page\n');
    const filename = await Promise.race([seen, new Promise<never>((_, reject) => setTimeout(() => { reject(new Error('no event')); }, 5000))]);
    handle?.close();
    expect(filename === null || filename.replaceAll('\\', '/').endsWith('page.md') || filename === 'di').toBe(true);
  });
});
