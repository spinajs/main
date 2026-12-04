import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';

import type { Logger } from './log.ts';

export type WatchDir = (
  dir: string,
  recursive: boolean,
  listener: (filename: string | null) => void,
  onError: (error: Error) => void,
) => { close(): void };

export const nodeWatchDir: WatchDir = (dir, recursive, listener, onError) => {
  const watcher = watch(dir, { recursive }, (_event, filename) => {
    listener(filename);
  });
  watcher.on('error', onError);
  return watcher;
};

const PRIVATE_PREFIXES = ['superpowers/', 'plans/'];

export function isIndexRelevant(filename: string | null): boolean {
  if (filename === null) return true;
  const path = filename.replaceAll('\\', '/');
  return path.endsWith('.md') && !PRIVATE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export const DEFAULT_DEBOUNCE_MS = 2000;

export interface DocsWatcherOptions {
  docsDir: string;
  gitIndexFile: string;
  onChange: () => void;
  log: Logger;
  debounceMs?: number;
  watchDir?: WatchDir;
}

export class DocsWatcher {
  private readonly options: DocsWatcherOptions;
  private readonly handles: { close(): void }[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: DocsWatcherOptions) {
    this.options = options;
  }

  start(): void {
    const watchDir = this.options.watchDir ?? nodeWatchDir;
    const onError = (error: Error): void => {
      this.options.log.warn(`docs watcher stopped: ${error.message}; restart the server to pick up later docs changes`);
    };
    this.handles.push(
      watchDir(this.options.docsDir, true, (filename) => {
        if (isIndexRelevant(filename)) this.schedule();
      }, onError),
    );
    // git replaces its index by renaming a lock file, so watch the folder and match the name.
    const indexName = basename(this.options.gitIndexFile);
    this.handles.push(
      watchDir(dirname(this.options.gitIndexFile), false, (filename) => {
        if (filename === indexName) this.schedule();
      }, onError),
    );
  }

  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const handle of this.handles.splice(0)) handle.close();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.options.onChange();
    }, this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  }
}
