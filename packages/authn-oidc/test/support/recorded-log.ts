import { inspect } from 'node:util';
import { Log, LogLevel } from '@spinajs/log';
import type { MemoryTarget } from '@spinajs/log';
import { useTestApp } from '@spinajs/testing';

/**
 * The warnings and errors of a logger in the running test, oldest first. A line holds the message and every field of an
 * entry, an error with its text and its causes. `@Logger` reads the configuration of the root container, so this is a root app
 * beside the child apps of a test.
 */
export function useRecordedLog(logger = 'authn-oidc'): () => string[] {
  // Loggers and the keys of warnOnce() live as long as the process: another file may have left some behind.
  beforeEach(() => Log.clearLoggers());

  const app = useTestApp({
    bootstrap: false,
    config: { logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] } },
    resolve: ['MemoryTarget'],
  });
  return () =>
    app()
      .container.get<MemoryTarget>('MemoryTarget')!
      .getRecords()
      .filter((e) => e.Variables.logger === logger && e.Level >= LogLevel.Warn)
      .map((e) => inspect(e.Variables, { depth: 10, breakLength: Infinity }));
}
