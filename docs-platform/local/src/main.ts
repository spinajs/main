import { join } from 'node:path';

import { LiveDocs } from '@docs-platform/core/store';

import { CliUsageError, USAGE, parseCliArgs, type CliOptions } from './args.ts';
import { CACHE_SITE_ORIGIN } from './build-cache.ts';
import { childCacheBuilder } from './child-builder.ts';
import { localCitations } from './citations.ts';
import { builderFingerprint } from './content-key.ts';
import { createLocalContext } from './context.ts';
import { executeEnabled, localExecute } from './execute/index.ts';
import { DEFAULT_CACHE_DIR, IndexCache } from './index-cache.ts';
import { loadIndexFile } from './index-file.ts';
import { createLogger, type Logger } from './log.ts';
import { DocsRefresher } from './refresher.ts';
import { SERVER_BIN_PATH, clientConfigText } from './print-config.ts';
import { DEFAULT_REPO_ROOT, gitIndexPath, readRepoInfo } from './repo.ts';
import { serveDocsOverHttp } from './serve-http.ts';
import { serveDocsOverStdio } from './serve-stdio.ts';
import { DocsWatcher } from './watch.ts';

export const NOT_READY_MESSAGE =
  'The SpinaJS docs index is still being built (the first start after a docs or builder change takes about 20-30 s). Retry in a few seconds.';

export async function main(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, log: Logger = createLogger()): Promise<number> {
  let options: CliOptions;
  try {
    options = parseCliArgs(argv, env);
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    log.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    process.stderr.write(`${USAGE}\n`);
    return 0;
  }
  if (options.printConfig) {
    process.stdout.write(`${clientConfigText({ bin: SERVER_BIN_PATH, port: options.port })}\n`);
    return 0;
  }

  const repo = await readRepoInfo(options.repo ?? DEFAULT_REPO_ROOT, options.repoUrl);
  const live = new LiveDocs({ commit: repo.head, siteOrigin: options.siteOrigin ?? CACHE_SITE_ORIGIN, message: NOT_READY_MESSAGE });
  const citations = localCitations({ siteOrigin: options.siteOrigin, webUrl: repo.webUrl, ref: repo.ref });
  const execute = localExecute(executeEnabled(options.execute, env));
  const context = createLocalContext(live, citations, log, repo.root, execute);
  const closers: (() => void)[] = [
    () => {
      void execute.close();
    },
  ];

  if (options.index !== undefined) {
    live.replace(await loadIndexFile(options.index, { siteOrigin: options.siteOrigin }));
    log.info(`serving ${options.index}: ${String(live.info.pageCount)} pages`);
  } else {
    const refresher = new DocsRefresher({
      live,
      repoRoot: repo.root,
      cache: new IndexCache(options.cacheDir ?? DEFAULT_CACHE_DIR),
      fingerprint: await builderFingerprint(),
      build: childCacheBuilder,
      siteOrigin: options.siteOrigin,
      log,
    });
    closers.push(() => {
      refresher.close();
    });
    void refresher.refresh();
    if (options.watch) {
      const watcher = new DocsWatcher({
        docsDir: join(repo.root, 'docs'),
        gitIndexFile: await gitIndexPath(repo.root),
        onChange: () => {
          void refresher.refresh();
        },
        log,
      });
      watcher.start();
      closers.push(() => {
        watcher.close();
      });
    }
  }

  let closed = false;
  const shutdown = (): void => {
    if (closed) return;
    closed = true;
    for (const close of closers) close();
  };

  if (options.http) {
    const http = await serveDocsOverHttp(context, live, options.port);
    closers.push(() => {
      void http.close();
    });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    log.info(`listening on ${http.url}`);
  } else {
    // A SIGTERM handler replaces Node's default exit, so exit explicitly after closing.
    process.once('SIGTERM', () => {
      shutdown();
      process.exit(0);
    });
    serveDocsOverStdio(context, shutdown);
    log.info(`serving ${repo.root} (ref ${repo.ref}) over stdio`);
  }
  return 0;
}
