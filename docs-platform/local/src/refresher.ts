import { loadPackedDocs, type LiveDocs } from '@docs-platform/core/store';

import type { CacheBuilder } from './child-builder.ts';
import { readDocsSnapshot } from './content-key.ts';
import type { IndexCache } from './index-cache.ts';
import type { Logger } from './log.ts';
import { git } from './repo.ts';

export interface RefresherOptions {
  live: LiveDocs;
  repoRoot: string;
  cache: IndexCache;
  fingerprint: string;
  build: CacheBuilder;
  siteOrigin: string | undefined;
  log: Logger;
}

export class DocsRefresher {
  private readonly options: RefresherOptions;
  private readonly abort = new AbortController();
  private currentKey: string | undefined;
  private running: Promise<void> | undefined;
  private rerun = false;

  constructor(options: RefresherOptions) {
    this.options = options;
  }

  get key(): string | undefined {
    return this.currentKey;
  }

  /** One refresh at a time; calls that arrive during a run fold into a single follow-up run. */
  refresh(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    const run = this.run().finally(() => {
      this.running = undefined;
      if (this.rerun && !this.abort.signal.aborted) {
        this.rerun = false;
        void this.refresh();
      }
    });
    this.running = run;
    return run;
  }

  whenIdle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  close(): void {
    this.abort.abort();
  }

  private async run(): Promise<void> {
    const { live, repoRoot, cache, fingerprint, build, siteOrigin, log } = this.options;
    try {
      const snapshot = await readDocsSnapshot(repoRoot, fingerprint);
      if (snapshot.key === this.currentKey) return;
      let key = snapshot.key;
      if (!(await cache.has(key))) {
        log.info(live.current ? 'docs changed; rebuilding the index in the background' : 'building the docs index (first start after a docs or builder change)');
        key = (await build(repoRoot, cache.dir, this.abort.signal)).key;
      }
      const started = performance.now();
      const docs = await loadPackedDocs(cache.source(key), { commit: await git(repoRoot, 'rev-parse', 'HEAD'), siteOrigin });
      live.replace(docs);
      this.currentKey = key;
      log.info(
        `docs index ready: ${String(docs.info.pageCount)} pages, ${String(docs.info.sectionCount)} sections, ` +
          `loaded in ${String(Math.round(performance.now() - started))} ms (cache ${key.slice(0, 12)})`,
      );
      await cache.prune(key);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      log.error('docs index refresh failed', error);
      if (!live.current) {
        const reason = error instanceof Error ? error.message : String(error);
        live.setPendingMessage(`The SpinaJS docs index could not be built: ${reason}. See the server log (stderr).`);
      }
    }
  }
}
