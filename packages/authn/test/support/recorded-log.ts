import { Log } from '@spinajs/log';
import type { ILogEntry, MemoryTarget } from '@spinajs/log';
import { useTestApp } from '@spinajs/testing';

/**
 * What the loggers of a name wrote in the running test, oldest first. `@Logger` reads the configuration of the root
 * container, so this is a root app beside the child container of a test.
 */
export function useRecordedLog(): (logger: string) => ILogEntry[] {
  // Loggers and the keys of warnOnce() live as long as the process: another file may have left some behind.
  beforeEach(() => Log.clearLoggers());

  const app = useTestApp({
    bootstrap: false,
    config: { logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] } },
    resolve: ['MemoryTarget'],
  });
  return (logger) => app().container.get<MemoryTarget>('MemoryTarget')!.getRecords().filter((e) => e.Variables.logger === logger);
}
