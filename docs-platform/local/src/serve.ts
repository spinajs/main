import type { LiveDocs } from '@docs-platform/core/store';

import type { LocalFeatureContext } from './context.ts';
import type { ServerIdentity } from './instructions.ts';
import type { Logger } from './log.ts';
import { serveDocsOverHttp } from './serve-http.ts';
import { serveDocsOverStdio } from './serve-stdio.ts';

export interface ServeOptions {
  context: LocalFeatureContext;
  live: LiveDocs;
  http: boolean;
  port: number;
  identity: ServerIdentity;
  closers: (() => void)[];
  log: Logger;
  /** Names what is served in the stdio start line. */
  label: string;
}

export async function serveDocs(options: ServeOptions): Promise<void> {
  const { closers, log } = options;
  let closed = false;
  const shutdown = (): void => {
    if (closed) return;
    closed = true;
    for (const close of closers) close();
  };

  if (options.http) {
    const http = await serveDocsOverHttp(options.context, options.live, options.port, options.identity);
    closers.push(() => {
      void http.close();
    });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    log.info(`listening on ${http.url}`);
    return;
  }
  // A SIGTERM handler replaces Node's default exit, so exit explicitly after closing.
  process.once('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });
  serveDocsOverStdio(options.context, shutdown, options.identity);
  log.info(`serving ${options.label} over stdio`);
}
